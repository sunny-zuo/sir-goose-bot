import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, inlineCode, type Role, userMention } from 'discord.js';
import type { GuildConfig } from '#models/guildConfig.model';
import type { BulkAction, BulkProgress, BulkResult } from '#services/bulkRoleSync';
import { guildRoleRules } from '#services/guildRoleRules';
import { configuredRoles } from '#src/verification/roles';
import type { RoleData } from '#types/Verification';
import { describeProblem, roleMentions } from '#util/roleMessages';

export type SyncReceipt = { title: 'Rules saved' | 'Verification enabled'; released?: readonly RoleData[] };

export function syncPrompt(config: GuildConfig, available: ReadonlyMap<string, Role>, receipt?: SyncReceipt) {
    const checked = guildRoleRules(config, available);
    const title = receipt?.title ?? 'Sync verification roles?';
    const managed = checked.success ? checked.value.managed : new Set(configuredRoles(config.verificationRules).map((role) => role.id));
    const retired = receipt?.released?.filter(({ id }) => available.has(id) && !managed.has(id)) ?? [];
    // A destructive choice must show the complete list and be possible to carry out.
    const canCleanUp =
        checked.success &&
        retired.length > 0 &&
        retired.length <= 40 &&
        retired.every(({ id }) => id !== config.guildId && available.get(id)?.editable);
    const lines: string[] = [];
    if (checked.success) {
        if (receipt) lines.push('**Sync now** updates existing members. **Done** leaves their roles as they are.');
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
        const names = oldRoles(retired);
        const keep = canCleanUp ? '**Sync and remove old roles** removes these from verified members only.' : 'Members keep these roles.';
        lines.push(`**Removed from the rules**  ${names}\n${keep}`);
    }
    const embed = new EmbedBuilder().setTitle(title).setDescription(lines.join('\n\n'));
    if (receipt?.released && config.previousVerificationRules) {
        embed.setFooter({ text: 'To go back, choose Restore previous in /verifyrules.' });
    }

    return { embed: embed.setColor(checked.success ? 'Blue' : 'Orange'), enabled: checked.success, cleanup: canCleanUp ? retired : [] };
}

function button(id: string, label: string, style = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}

export function syncActions({
    cleanup,
    receipt,
    offerPreview,
}: {
    cleanup: readonly RoleData[];
    receipt?: SyncReceipt;
    offerPreview: boolean;
}) {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button('sync', 'Sync now', ButtonStyle.Primary));
    if (offerPreview) row.addComponents(button('preview', 'Preview changes'));
    if (cleanup.length) row.addComponents(button('cleanup', 'Sync and remove old roles', ButtonStyle.Danger));
    return row.addComponents(button('skip', receipt ? 'Done' : 'Skip'));
}

export function cancelAction(preview: boolean) {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(button('cancelSync', preview ? 'Cancel preview' : 'Cancel sync'));
}

function count(n: number, label: string) {
    return `${n} ${label}${n === 1 ? '' : 's'}`;
}

function oldRoles(cleanup: readonly RoleData[]) {
    return roleMentions(
        cleanup.map(({ id }) => id),
        40
    );
}

export function previewSummary({ impact, changed, failedIds, processed }: BulkResult, cleanup: readonly RoleData[]) {
    if (!impact) throw new Error('Missing bulk preview');
    const { additions, removals, nicknames, cleanupMembers, cleanupRemovals } = impact;
    const lines = [`**Sync now** · ${count(impact.members, 'member')} affected`];
    const changes = [
        additions && count(additions, 'role addition'),
        removals && count(removals, 'role removal'),
        nicknames && count(nicknames, 'nickname update'),
    ];
    if (impact.members) lines.push(changes.filter(Boolean).join(' · '));
    if (cleanup.length) {
        const extra = cleanupRemovals
            ? `${count(cleanupRemovals, 'extra removal')} for ${count(cleanupMembers, 'verified member')}.`
            : 'No extra removals found.';
        lines.push(`\n**Sync and remove old roles** · ${count(changed, 'member')} affected in total`, `${extra}\n${oldRoles(cleanup)}`);
    }
    if (removals || cleanupRemovals) lines.push('\nThis can remove manually assigned roles from verified members.');
    if (impact.examples.length) {
        lines.push('\n**Examples**');
        for (const { userId, add, remove, cleanup, nicknameChanged } of impact.examples) {
            const changes = [
                add.length && `Add ${roleMentions(add, 3)}`,
                remove.length && `Remove ${roleMentions(remove, 3)}`,
                nicknameChanged && 'Update nickname',
                cleanup.length && `With cleanup, remove ${roleMentions(cleanup, 3)}`,
            ];
            lines.push(`${userMention(userId)} — ${changes.filter(Boolean).join(' · ')}`);
        }
    }
    if (failedIds.length) lines.push(`\nI couldn’t check ${count(failedIds.length, 'member')}. Sync will try them again.`);
    return new EmbedBuilder()
        .setTitle('Sync preview')
        .setDescription(lines.join('\n'))
        .setFooter({ text: `Scanned ${count(processed, 'member')}. No changes made. Roles are checked again when you sync.` })
        .setColor(failedIds.length ? 'Orange' : 'Blue');
}

function progressBar({ processed, total }: BulkProgress) {
    if (!total) return '';
    const width = 20;
    const complete = Math.floor((processed / total) * width);
    return `${inlineCode('█'.repeat(complete) + '░'.repeat(width - complete))}  ${processed}/${total} members processed`;
}

function counts({ changed, unchanged, failedIds, skipped, blocked }: BulkProgress) {
    return [
        changed && `Updated ${count(changed, 'member')}.`,
        unchanged && `${unchanged} already up to date.`,
        skipped + blocked && `${skipped + blocked} skipped.`,
        failedIds.length && `I couldn’t finish updating ${count(failedIds.length, 'member')}.`,
    ]
        .filter(Boolean)
        .join(' ');
}

export function progressEmbed(progress: BulkProgress, action: BulkAction) {
    const preview = action.kind === 'preview';
    const title = preview ? 'Checking members' : action.kind === 'retry' ? 'Retrying failed members' : 'Syncing verification roles';
    const description = [progressBar(progress), !preview && counts(progress)].filter(Boolean).join('\n\n');
    return new EmbedBuilder().setTitle(title).setDescription(description).setColor('Blue');
}

export function finalSummary(result: BulkResult, action: BulkAction) {
    const { cleanup } = action;
    const { outcome, failedIds } = result;
    const preview = action.kind === 'preview';
    const lines = [progressBar(result), preview ? '' : counts(result)];
    let title = preview ? 'Preview stopped' : 'Sync stopped';
    if (outcome === 'complete') {
        title = failedIds.length ? 'Some roles still need attention' : 'Sync complete';
        if (!result.changed && !result.unchanged && !failedIds.length) lines.push('No eligible members to update.');
        if (failedIds.length)
            lines.push(
                cleanup.length
                    ? 'Choose **Retry failed members** in the private report to finish cleanup.'
                    : 'Use the private report to retry failed members, or run `/verifyall` again.'
            );
    } else if (outcome === 'settings-changed') {
        lines.push('Verification settings changed. Review the rules before retrying.');
    } else if (outcome === 'cancelled') {
        title = preview ? 'Preview cancelled' : 'Sync cancelled';
        lines.push(preview || !result.processed ? 'No roles changed.' : 'Completed changes stay in place.');
    } else if (!result.total) {
        lines.push('I couldn’t load the member list. No roles changed. Try again in a moment.');
    } else {
        lines.push('Review the rules and try again.');
    }
    if (cleanup.length && !preview && (failedIds.length || outcome !== 'complete')) {
        const note =
            outcome === 'complete' ? 'Check old roles manually if you can’t retry.' : 'Check old roles manually for members left to sync.';
        lines.push(`${note}\n${oldRoles(cleanup)}`);
    }
    return new EmbedBuilder()
        .setTitle(title)
        .setColor(outcome === 'complete' && !failedIds.length ? 'Green' : 'Orange')
        .setDescription(lines.filter(Boolean).join('\n\n'));
}

export function privateFailures({ failures, failedIds, outcome }: BulkResult, cleanup: readonly RoleData[]) {
    const lines = failures.map(({ userId, problem }) => `${userMention(userId)} — ${describeProblem(problem, 1)}`);
    const more = failedIds.length - failures.length;
    if (more) lines.push(`And ${more} more.`);
    const retry = outcome !== 'settings-changed';
    if (retry && failures.some(({ problem }) => problem.error === 'update-failed' || problem.error === 'partial-update')) {
        lines.push('\nCheck **Manage Roles** and move Sir Goose above the affected roles before retrying.');
    }
    if (retry && cleanup.length) lines.push(`\nRetry also removes these old roles from verified members only.\n${oldRoles(cleanup)}`);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        button('retry', 'Retry failed members', cleanup.length ? ButtonStyle.Danger : ButtonStyle.Primary),
        button('done', 'Done')
    );
    return {
        embeds: [new EmbedBuilder().setColor('Orange').setTitle('Members to check').setDescription(lines.join('\n'))],
        components: retry ? [row] : [],
        allowedMentions: { parse: [] as const },
    };
}
