import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { canManageVerification } from '#util/verificationAccess';
import {
    MessageFlags,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChatInputCommandInteraction,
    EmbedBuilder,
    Guild,
    inlineCode,
    ButtonInteraction,
    PermissionsBitField,
    userMention,
} from 'discord.js';
import Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import { GuildConfigCache } from '#util/guildConfigCache';
import { assignGuildRoles, assignmentStatus } from '#services/roleAssignmentService';
import { guildRoleRules } from '#services/guildRoleRules';
import { configuredRoles } from '#src/verification/roles';
import { waitForButton } from '#util/message';
import { logger } from '#util/logger';
import { RoleData } from '#types/Verification';
import { describeProblem, roleMentions } from '#util/roleMessages';

export class VerifyAll extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verifyall',
            description: 'Review and sync roles for verified and unverified members',
            category: 'Admin',
            cooldownSeconds: 3600,
            cooldownMaxUses: 5,
            isTextCommand: false,
            isSlashCommand: true,
            guildOnly: true,
            clientPermissions: [PermissionsBitField.Flags.ManageRoles],
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
        });
    }

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        if (!interaction.guild) return;
        await interaction.deferReply();

        await offerBulkSync(interaction);
    }
}

type SyncReceipt = { title: 'Rules saved' | 'Verification enabled'; released?: readonly RoleData[] };

export async function offerBulkSync(interaction: ChatInputCommandInteraction | ButtonInteraction, receipt?: SyncReceipt) {
    const { guild } = interaction;
    if (!guild) return;
    // A full fetch can leave deleted IDs in discord.js's cache. Only the returned
    // collection represents the roles Discord actually reported.
    const [config, available] = await Promise.all([GuildConfigCache.fetchConfig(guild.id), guild.roles.fetch()]);
    const checked = guildRoleRules(config, available);
    const title = receipt?.title ?? 'Sync verification roles?';
    const managed = checked.success ? checked.value.managed : new Set(configuredRoles(config.verificationRules).map((role) => role.id));
    const retired = receipt?.released?.filter(({ id }) => available.has(id) && !managed.has(id)) ?? [];
    // A destructive choice must show the complete list and be possible to carry out.
    const canCleanUp =
        checked.success &&
        retired.length > 0 &&
        retired.length <= 40 &&
        retired.every(({ id }) => id !== guild.id && available.get(id)?.editable);
    const lines: string[] = [];
    if (checked.success) {
        if (receipt) lines.push('Choose **Sync now** to update existing members or **Done** to leave their roles as they are.');
        const { unverifiedRoleIds } = checked.value;
        const otherRoles = [...managed.keys()].filter((id) => !unverifiedRoleIds.includes(id));
        lines.push('Syncing can remove manually assigned roles from verified members.');
        if (unverifiedRoleIds.length) {
            lines.push(
                `**Unverified roles**  ${roleMentions(unverifiedRoleIds, 40)}\nUnverified members get missing roles and keep all existing roles.`
            );
        }
        if (otherRoles.length) {
            const label = unverifiedRoleIds.length ? 'Other roles to sync' : 'Roles to sync';
            lines.push(`**${label}**  ${roleMentions(otherRoles, 40)}`);
        }
    } else {
        lines.push(describeProblem(checked, retired.length ? 15 : 20));
    }
    if (retired.length) {
        const names = roleMentions(
            retired.map((role) => role.id),
            40
        );
        const keep = canCleanUp ? '**Sync and remove old roles** removes these from verified members only.' : 'Members keep these roles.';
        lines.push(`**Removed from the rules**  ${names}\n${keep}`);
    }
    const embed = new EmbedBuilder().setTitle(title).setDescription(lines.join('\n\n'));
    if (receipt?.released && config.previousVerificationRules) {
        embed.setFooter({ text: 'To go back, choose Restore previous in /verifyrules.' });
    }
    if (!checked.success) {
        await interaction.editReply({ embeds: [embed.setColor('Orange')], components: [], attachments: [] });
        return;
    }

    const revision = config.updatedAt?.getTime();
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('sync').setLabel('Sync now').setStyle(ButtonStyle.Primary)
    );
    if (canCleanUp) {
        row.addComponents(new ButtonBuilder().setCustomId('cleanup').setLabel('Sync and remove old roles').setStyle(ButtonStyle.Danger));
    }
    row.addComponents(
        new ButtonBuilder()
            .setCustomId('skip')
            .setLabel(receipt ? 'Done' : 'Skip')
            .setStyle(ButtonStyle.Secondary)
    );
    const prompt = await interaction.editReply({ embeds: [embed.setColor('Blue')], components: [row], attachments: [] });
    const choice = await waitForButton(prompt, interaction.user.id);
    if (choice?.customId !== 'sync' && !(choice?.customId === 'cleanup' && canCleanUp)) {
        const skipped = {
            embeds: [
                new EmbedBuilder()
                    .setTitle(title)
                    .setColor('Blue')
                    .setDescription('No roles changed. Current rules apply the next time each member syncs.'),
            ],
            components: [],
        };
        if (choice) await choice.update(skipped);
        else await interaction.editReply(skipped);
        return;
    }
    await choice.deferUpdate();
    const cleanup = choice.customId === 'cleanup' ? retired : [];
    const [current, roles] = await Promise.all([GuildConfigCache.fetchConfig(guild.id, true), guild.roles.fetch()]);
    if (
        !canManageVerification(choice) ||
        current.updatedAt?.getTime() !== revision ||
        !guildRoleRules(current, roles, { cleanup }).success
    ) {
        await choice.editReply({
            content: 'Roles, permissions or verification settings changed. Review the rules again before syncing.',
            embeds: [],
            components: [],
        });
        return;
    }

    const message = await choice.editReply({ content: 'Loading members…', embeds: [], components: [] });
    // Import reviews are ephemeral. Only the interaction can edit their progress.
    const details = await runBulkSync(
        guild,
        (embed) => {
            const update = { content: null, embeds: [embed] };
            return receipt ? choice.editReply(update) : message.edit(update);
        },
        revision,
        cleanup
    );
    if (!details) return;

    // /verifyall has public progress. Keep failure details private in both flows.
    await choice
        .followUp({
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
            embeds: [details],
        })
        .catch((error) => logger.warn({ err: error, guildId: guild.id }, 'Could not deliver private verification details'));
}

function progressBar(processed: number, total: number): string {
    const width = 20;
    const complete = Math.floor((processed / total) * width);
    return `${inlineCode('█'.repeat(complete) + '░'.repeat(width - complete))}  ${processed}/${total} members processed`;
}

type BulkCounts = Record<ReturnType<typeof assignmentStatus>, number>;

function summary({ changed, unchanged, failed }: BulkCounts, cleanup: boolean): string {
    const done = [changed && `Updated ${changed} member${changed === 1 ? '' : 's'}.`, unchanged && `${unchanged} already up to date.`]
        .filter(Boolean)
        .join(' ');
    if (!failed) return done || 'No eligible members to update.';

    const retry = cleanup
        ? 'Check old roles manually. `/verifyall` only syncs the current rules.'
        : 'Check my role permissions, then run `/verifyall` again.';
    const warning = `I couldn’t finish updating ${failed} member${failed === 1 ? '' : 's'}. ${retry}`;
    return [done, warning].filter(Boolean).join('\n\n');
}

function privateFailureReport(examples: readonly string[], failed: number) {
    if (!failed) return;
    const more = failed - examples.length;
    const description = examples.join('\n') + (more ? `\nAnd ${more} more.` : '');
    return new EmbedBuilder().setColor('Orange').setTitle('Members to check').setDescription(description);
}

async function runBulkSync(
    guild: Guild,
    update: (embed: EmbedBuilder) => Promise<unknown>,
    revision: number | undefined,
    cleanup: readonly RoleData[]
) {
    // Losing access to the progress message must not interrupt an approved cleanup.
    let processed = 0;
    let total = 0;
    const report = (title: string, color: 'Blue' | 'Green' | 'Orange', detail?: string) => {
        const description = [total ? progressBar(processed, total) : '', detail].filter(Boolean).join('\n\n');
        const embed = new EmbedBuilder().setTitle(title).setDescription(description).setColor(color);
        return update(embed).catch((error) => {
            logger.warn({ err: error, guildId: guild.id, processed }, 'Could not display bulk verification progress');
        });
    };
    const counts: BulkCounts = { changed: 0, unchanged: 0, blocked: 0, skipped: 0, failed: 0 };
    const failures: string[] = [];
    try {
        const members = await guild.members.fetch();
        total = members.size;
        if (total) await report('Syncing verification roles', 'Blue');
        let lastUpdate = Date.now();
        for (const member of members.values()) {
            const result = await assignGuildRoles(guild, member.id, { kind: 'bulk', revision, cleanup });
            if (!result.success && (result.error === 'disabled' || result.error === 'settings-changed')) {
                await report('Sync stopped', 'Orange', 'Verification settings changed. Review the rules before retrying.');
                return privateFailureReport(failures, counts.failed);
            }
            const status = assignmentStatus(result);
            counts[status]++;
            if (status === 'failed' && !result.success && failures.length < 3) {
                failures.push(`${userMention(member.id)} — ${describeProblem(result, 1)}`);
            }
            processed++;
            if (processed < total && Date.now() - lastUpdate >= 8000) {
                await report('Syncing verification roles', 'Blue');
                lastUpdate = Date.now();
            }
        }
        logger.info({ guildId: guild.id, ...counts }, 'Bulk verification complete');
        await report(
            counts.failed ? 'Some roles still need attention' : 'Sync complete',
            counts.failed ? 'Orange' : 'Green',
            summary(counts, cleanup.length > 0)
        );
    } catch (error) {
        logger.error({ err: error, guildId: guild.id, processed }, 'Bulk role sync interrupted');
        await report('Sync stopped', 'Orange', 'Review the rules and try again.');
    }
    return privateFailureReport(failures, counts.failed);
}
