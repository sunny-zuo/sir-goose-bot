import { ButtonInteraction, ChatInputCommandInteraction, ComponentType, EmbedBuilder, Guild, Message, MessageFlags } from 'discord.js';
import { mergeRetry, runBulkSync, type BulkAction, type BulkResult, type BulkScope } from '#services/bulkRoleSync';
import { guildRoleRules } from '#services/guildRoleRules';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import { waitForButton } from '#util/message';
import { canManageVerification } from '#util/verificationAccess';
import {
    cancelAction,
    finalSummary,
    previewSummary,
    privateFailures,
    progressEmbed,
    retryReceipt,
    syncPrompt,
    type SyncReceipt,
} from './views';

// Only a scan or a write holds the server. Waiting for an admin never does.
const activeGuilds = new Set<string>();

type Prompt =
    | { kind: 'offer'; source: ChatInputCommandInteraction | ButtonInteraction; message: Message }
    | { kind: 'preview'; source: ButtonInteraction; message: Message; canRemove: boolean }
    | { kind: 'retry'; source: ButtonInteraction; message: Message; summary: BulkResult; retry: BulkAction };

async function closePrompt(prompt: Prompt, choice: ButtonInteraction | null, dismissed?: EmbedBuilder) {
    // Keep the private report readable after its buttons expire.
    const update = dismissed ? { content: null, embeds: [dismissed], components: [] } : { components: [] };
    if (choice) await choice.update(update);
    else if (prompt.kind === 'retry') await prompt.source.webhook.editMessage(prompt.message.id, update);
    else await prompt.source.editReply(update);
}

function selectedAction(prompt: Prompt, id: string, scope: BulkScope): BulkAction | undefined {
    if (prompt.kind === 'retry') return id === 'retry' ? prompt.retry : undefined;
    if (id === 'preview' && prompt.kind === 'offer') return { ...scope, kind: 'preview' };
    if (id === 'sync') return { ...scope, kind: 'sync', cleanup: [] };
    if (id === 'cleanup' && prompt.kind === 'preview' && prompt.canRemove) return { ...scope, kind: 'sync' };
}

export async function offerBulkSync(interaction: ChatInputCommandInteraction | ButtonInteraction, receipt?: SyncReceipt) {
    const { guild } = interaction;
    if (!guild) return;
    // Only the fetched collection excludes deleted roles that can linger in Discord's cache.
    const [config, available] = await Promise.all([GuildConfigCache.fetchConfig(guild.id), guild.roles.fetch()]);
    const { embed, components, cleanup, dismissed } = syncPrompt(config, available, receipt);
    const offer = { embeds: [embed], components, attachments: [] };
    const original = await interaction.editReply(offer);
    if (!components.length) return;

    let prompt: Prompt = { kind: 'offer', source: interaction, message: original };
    const scope: BulkScope = { revision: config.updatedAt?.getTime(), cleanup };
    while (true) {
        const choice = await waitForButton(prompt.message, interaction.user.id);
        const action: BulkAction | undefined = choice ? selectedAction(prompt, choice.customId, scope) : undefined;
        if (!choice || !action) {
            const showReceipt = prompt.kind === 'offer' || (prompt.kind === 'preview' && receipt && choice);
            await closePrompt(prompt, choice, showReceipt ? dismissed : undefined).catch((err) =>
                logger.warn({ err, server: guild.name }, 'Could not close bulk sync controls')
            );
            return;
        }
        if (activeGuilds.has(guild.id)) {
            await choice.reply({
                flags: MessageFlags.Ephemeral,
                content: 'An update or preview is already running in this server. Try again when it finishes.',
            });
            continue;
        }
        activeGuilds.add(guild.id);
        let result: BulkResult | undefined;
        try {
            // /verifyall uses a separate private preview. Its sync still runs on the public command message.
            const publicMessage = !receipt && action.kind !== 'retry' ? original : undefined;
            result = await runAction(guild, choice, action, {
                publicMessage,
                fromPreview: prompt.kind === 'preview',
                kept: action.kind === 'sync' && !action.cleanup.length ? cleanup : [],
            });
        } finally {
            activeGuilds.delete(guild.id);
        }
        if (!result) return;
        if (action.kind === 'preview') {
            if (!canManageVerification(choice)) {
                await choice.editReply({
                    content: 'You need Manage Server and Manage Roles to view the preview.',
                    embeds: [],
                    components: [],
                });
                return;
            }
            // A later /verifyall cannot recover the cleanup choice from this import.
            if (receipt && (result.outcome === 'cancelled' || result.outcome === 'interrupted')) {
                const content =
                    result.outcome === 'cancelled'
                        ? 'Preview cancelled. No roles changed.'
                        : 'I couldn’t finish the preview. No roles changed.';
                const message = await choice.editReply({ ...offer, content });
                prompt = { kind: 'offer', source: choice, message };
                continue;
            }
            if (result.outcome !== 'complete') {
                await choice.editReply({ content: null, embeds: [finalSummary(result, action)], components: [] });
                return;
            }
            const preview = previewSummary(result, cleanup);
            const message = await choice.editReply({
                content: null,
                allowedMentions: { parse: [] },
                embeds: [preview.embed],
                components: preview.components,
            });
            if (!preview.components.length) return;
            prompt = { kind: 'preview', source: choice, message, canRemove: preview.canRemove };
            continue;
        }

        let summary: BulkResult = result;
        if (prompt.kind === 'retry') {
            summary = mergeRetry(prompt.summary, result);
            // Only the overall totals belong on the original message. The retry itself stays private.
            const kept = action.cleanup.length ? [] : cleanup;
            const update = { embeds: [finalSummary(summary, action, kept)] };
            await (receipt ? interaction.editReply(update) : original.edit(update)).catch((err) =>
                logger.warn({ err, server: guild.name }, 'Could not refresh bulk update totals')
            );
        }

        const details = result.failedIds.length && canManageVerification(choice) ? privateFailures(result, action.cleanup) : undefined;
        let message: Message | undefined;
        try {
            if (action.kind === 'retry' && result.outcome === 'complete') {
                message = await choice.editReply({ content: null, ...(details ?? retryReceipt(result)) });
            } else if (details) {
                message = await choice.followUp({ flags: MessageFlags.Ephemeral, ...details });
            }
        } catch (error) {
            logger.warn({ err: error, server: guild.name }, 'Could not deliver private verification details');
            return;
        }
        if (!message || !details?.components.length) return;
        prompt = { kind: 'retry', source: choice, message, summary, retry: { ...action, kind: 'retry', memberIds: result.failedIds } };
    }
}

async function runAction(
    guild: Guild,
    choice: ButtonInteraction,
    action: BulkAction,
    { publicMessage, fromPreview, kept }: { publicMessage?: Message; fromPreview: boolean; kept: BulkScope['cleanup'] }
) {
    const preview = action.kind === 'preview';
    if (preview && publicMessage) {
        await choice.deferReply({ flags: MessageFlags.Ephemeral });
        await publicMessage.edit({ content: 'Private preview requested. No roles changed.', embeds: [], components: [] });
    } else {
        await choice.deferUpdate();
    }

    const checked = await Promise.all([GuildConfigCache.fetchConfig(guild.id, true), guild.roles.fetch()]).catch((err) =>
        logger.warn({ err, server: guild.name }, 'Could not check settings before bulk sync')
    );
    if (!checked) {
        await choice.editReply({
            content: 'I couldn’t check the current roles and settings. Try again in a moment.',
            embeds: [],
            components: [],
        });
        return;
    }
    const [current, roles] = checked;
    if (
        !canManageVerification(choice) ||
        choice.guild.id !== guild.id ||
        current.updatedAt?.getTime() !== action.revision ||
        !guildRoleRules(current, roles, { cleanup: action.cleanup }).success
    ) {
        await choice.editReply({
            content: 'Roles, permissions or verification settings changed. Review the rules before updating roles.',
            embeds: [],
            components: [],
        });
        return;
    }
    const loading = { content: 'Loading members…', embeds: [], components: [cancelAction(preview)] };
    const isPublic = !!publicMessage && !preview;
    if (isPublic && fromPreview) {
        await choice.editReply({ content: 'Update started. Follow progress in this channel.', embeds: [], components: [] });
    }
    const message = isPublic && fromPreview ? await publicMessage.edit(loading) : await choice.editReply(loading);
    const controller = new AbortController();
    const collector = message.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (i) => i.customId === 'cancelSync' && i.user.id === choice.user.id,
    });
    collector.on('collect', (cancel) => {
        controller.abort();
        void cancel.deferUpdate().catch((err) => logger.warn({ err }, 'Could not acknowledge cancellation'));
    });
    const update = async (embed: EmbedBuilder, finished = false) => {
        const payload = { content: null, embeds: [embed], components: finished ? [] : loading.components };
        // Ephemeral messages require interaction edits. Public progress can outlive the interaction.
        // Losing either message must not interrupt an approved cleanup.
        await (isPublic ? message.edit(payload) : choice.editReply(payload)).catch((err) =>
            logger.warn({ err, server: guild.name }, 'Could not display bulk verification progress')
        );
    };
    try {
        const result = await runBulkSync(guild, action, controller.signal, (progress) => update(progressEmbed(progress, action)));
        // A completed retry replaces its private progress with the refreshed report.
        if (action.kind === 'sync' || (action.kind === 'retry' && result.outcome !== 'complete')) {
            await update(finalSummary(result, action, kept), true);
        }
        return result;
    } finally {
        collector.stop();
    }
}
