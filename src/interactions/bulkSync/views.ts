import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, inlineCode, type Role, userMention } from 'discord.js';
import type { GuildConfig } from '#models/guildConfig.model';
import type { BulkAction, BulkProgress, BulkResult } from '#services/bulkRoleSync';
import { guildRoleRules } from '#services/guildRoleRules';
import { configuredRoles } from '#src/verification/roles';
import type { RoleData } from '#types/Verification';
import { describeProblem, roleMentions } from '#util/roleMessages';

export type SyncReceipt = { title: 'Rules saved' | 'Verification enabled'; released?: readonly RoleData[] };

const removalNotice = 'Only verified members can lose roles, including ones assigned manually.';
const maxOldRoles = 40;

function button(id: string, label: string, style = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}

function count(n: number, label: string) {
    return `${n} ${label}${n === 1 ? '' : 's'}`;
}

function oldRoles(roles: readonly RoleData[]) {
    return roleMentions(
        roles.map(({ id }) => id),
        maxOldRoles
    );
}

export function syncPrompt(config: GuildConfig, available: ReadonlyMap<string, Role>, receipt?: SyncReceipt) {
    const checked = guildRoleRules(config, available);
    const managed = checked.success ? checked.value.managed : new Set(configuredRoles(config.verificationRules).map((role) => role.id));
    const retired = (receipt?.released ?? []).flatMap(({ id }) => {
        const role = available.get(id);
        return role && !managed.has(id) ? [role] : [];
    });
    // The preview must show every role the admin can approve for removal.
    const cleanup =
        checked.success && retired.length <= maxOldRoles && retired.every((role) => role.id !== config.guildId && role.editable)
            ? retired.map(({ id, name }) => ({ id, name }))
            : [];
    const title = receipt?.title ?? 'Update verification roles?';
    const embed = new EmbedBuilder().setTitle(title).setColor(checked.success ? 'Blue' : 'Orange');
    const lines: string[] = [];
    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (checked.success) {
        if (!receipt) lines.push('Preview the changes privately or apply this server’s verification rules to all members now.');
        else if (receipt.title === 'Rules saved') lines.push('No roles have changed yet. **Apply the new rules to existing members?**');
        else lines.push('No roles have changed yet. **Update existing members now?**');
        embed.setFooter({ text: removalNotice });
        components.push(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                button('preview', 'Preview changes', ButtonStyle.Primary),
                button('sync', 'Update now'),
                button('skip', 'Not now')
            )
        );
    } else {
        lines.push(describeProblem(checked, retired.length ? 15 : 20));
    }

    const saved = ['No roles changed.'];
    if (retired.length) {
        const single = retired.length === 1;
        const roles = single ? oldRoles(retired) : count(retired.length, 'old role');
        const kept = `Members keep ${oldRoles(retired)}.`;
        lines.push(
            cleanup.length
                ? `Members keep ${roles} by default. To remove ${single ? 'it' : 'them'}, choose **Preview changes** before leaving this screen.`
                : kept
        );
        saved.push(kept);
    }
    if (receipt) saved.push(retired.length ? '`/verifyall` only applies the current rules.' : 'To update members later, use `/verifyall`.');
    const dismissed = new EmbedBuilder()
        .setTitle(receipt?.title ?? 'Update cancelled')
        .setDescription(saved.join(' '))
        .setColor('Blue');
    if (receipt?.released && config.previousVerificationRules) {
        const restore = { text: 'To go back to the old rules, choose Restore previous in /verifyrules.' };
        dismissed.setFooter(restore);
        if (!checked.success) embed.setFooter(restore);
    }
    return { embed: embed.setDescription(lines.join('\n\n')), components, cleanup, dismissed };
}

export function cancelAction(preview: boolean) {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(button('cancelSync', preview ? 'Cancel preview' : 'Cancel update'));
}

function previewActions(cleanup: readonly RoleData[], onlyCleanup: boolean) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    if (cleanup.length) {
        const single = cleanup.length === 1 ? cleanup[0].name : undefined;
        const label = single && single.length <= 24 ? single : cleanup.length === 1 ? 'old role' : 'old roles';
        if (onlyCleanup) {
            return row.addComponents(button('skip', `Keep ${label}`), button('cleanup', `Remove ${label}`, ButtonStyle.Danger));
        }
        row.addComponents(
            button('sync', `Update & keep ${label}`, ButtonStyle.Primary),
            button('cleanup', `Update & remove ${label}`, ButtonStyle.Danger)
        );
    } else {
        row.addComponents(button('sync', 'Update roles', ButtonStyle.Primary));
    }
    return row.addComponents(button('skip', 'Not now'));
}

export function previewSummary(result: BulkResult, retired: readonly RoleData[]) {
    const { impact, changed, failedIds, cleanupMembers } = result;
    if (!impact) throw new Error('Missing bulk preview');
    const { members, additions, removals, nicknames, examples, cleanupExamples } = impact;
    const embed = new EmbedBuilder().setTitle('Role preview').setColor(failedIds.length ? 'Orange' : 'Blue');
    if (!changed && !failedIds.length) {
        embed.setDescription(result.unchanged ? 'Everyone I checked is up to date.' : 'No eligible members to update.');
        return { embed, canRemove: false, components: [] };
    }

    const lines: string[] = [];
    if (members) lines.push(`**${count(members, 'member')} would be updated**`);
    if (members > examples.length || examples.some(({ add, remove }) => add.length > 3 || remove.length > 3)) {
        lines.push(
            [
                additions && count(additions, 'role addition'),
                removals && count(removals, 'role removal'),
                nicknames && count(nicknames, 'nickname update'),
            ]
                .filter(Boolean)
                .join(' · ')
        );
    }
    if (members > examples.length) lines.push('\n**Examples**');
    for (const { userId, add, remove, nicknameChanged } of examples) {
        const changes = [
            add.length && `Add ${roleMentions(add, 3)}`,
            remove.length && `Remove ${roleMentions(remove, 3)}`,
            nicknameChanged && 'Update nickname',
        ];
        lines.push(`${userMention(userId)} — ${changes.filter(Boolean).join(' · ')}`);
    }

    if (failedIds.length) lines.push(`\nI couldn’t check ${count(failedIds.length, 'member')}. I’ll try again when you update roles.`);

    // A failed lookup may still need cleanup when the update checks again.
    const cleanup = cleanupMembers || failedIds.length ? retired : [];
    const onlyCleanup = !members && !failedIds.length;
    if (cleanup.length) {
        const single = cleanup.length === 1;
        const question = onlyCleanup ? 'Remove' : 'Also remove';
        const roles = single ? oldRoles(cleanup) : 'these old roles';
        lines.push(`\n**${question} ${roles}?**`);
        if (!single) lines.push(oldRoles(cleanup));
        if (cleanupMembers) {
            const who =
                cleanupMembers === cleanupExamples.length
                    ? new Intl.ListFormat('en').format(cleanupExamples.map((id) => userMention(id)))
                    : count(cleanupMembers, 'verified member');
            const total = members && changed > members ? ` That brings the total to **${count(changed, 'member')}**.` : '';
            lines.push(`${who} would lose ${single ? 'it' : 'at least one of these roles'}.${total}`);
            if (onlyCleanup) lines.push('No other updates are needed.');
        } else {
            lines.push('This would only affect verified members I couldn’t check.');
        }
    }
    embed.setDescription(lines.join('\n').trim()).setFooter({ text: 'No roles have changed yet. ' + removalNotice });
    return { embed, canRemove: cleanup.length > 0, components: [previewActions(cleanup, onlyCleanup)] };
}

function progressBar({ processed, total }: BulkProgress) {
    if (!total) return '';
    const width = 20;
    const complete = Math.floor((processed / total) * width);
    return `${inlineCode('█'.repeat(complete) + '░'.repeat(width - complete))}  ${processed}/${total} ${total === 1 ? 'member' : 'members'} processed`;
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
    const title = preview ? 'Checking members' : action.kind === 'retry' ? 'Retrying failed members' : 'Updating verification roles';
    const description = [progressBar(progress), !preview && counts(progress)].filter(Boolean).join('\n\n');
    return new EmbedBuilder().setTitle(title).setDescription(description).setColor('Blue');
}

export function finalSummary(result: BulkResult, action: BulkAction, kept: readonly RoleData[] = []) {
    const { cleanup } = action;
    const { outcome, failedIds, changed, unchanged, cleanupMembers } = result;
    const preview = action.kind === 'preview';
    const lines = [outcome !== 'complete' && progressBar(result), !preview && counts(result)];
    let title = preview ? 'Preview stopped' : 'Update stopped';
    if (outcome === 'complete') {
        if (failedIds.length) {
            title = 'Some roles still need attention';
            lines.push(action.kind === 'retry' ? 'See the private report for details.' : 'Use the private report to retry failed updates.');
        } else {
            title = changed ? 'Roles updated' : 'No changes needed';
            if (!changed && !unchanged) lines.push('No eligible members to update.');
            if (kept.length) lines.push(`Members kept ${oldRoles(kept)}.`);
            // A partial write can remove a role before a later addition fails.
            // After a retry only the member totals are reliable.
            if (cleanupMembers && action.kind !== 'retry') {
                const roles = cleanup.length === 1 ? oldRoles(cleanup) : 'old roles';
                lines.push(`Removed ${roles} from ${count(cleanupMembers, 'verified member')}.`);
            }
        }
    } else if (outcome === 'settings-changed') {
        lines.push('Verification settings changed. Review the rules before retrying.');
    } else if (outcome === 'cancelled') {
        title = preview ? 'Preview cancelled' : 'Update cancelled';
        lines.push(preview || !result.processed ? 'No roles changed.' : 'Completed changes stay in place.');
    } else if (!result.total) {
        lines.push('I couldn’t load the member list. No roles changed. Try again in a moment.');
    } else {
        lines.push('Review the rules and try again.');
    }
    if (cleanup.length && !preview && (failedIds.length || outcome !== 'complete')) {
        const roles = oldRoles(cleanup);
        lines.push(
            outcome === 'complete' ? `If you can’t retry, check ${roles} manually.` : `Check ${roles} manually for members left to update.`
        );
    }
    return new EmbedBuilder()
        .setTitle(title)
        .setColor(outcome === 'complete' && !failedIds.length ? 'Green' : 'Orange')
        .setDescription(lines.filter(Boolean).join('\n\n'));
}

export function retryReceipt(result: BulkResult) {
    const resolved = result.changed + result.unchanged;
    const description =
        resolved === result.total
            ? resolved === 1
                ? 'The failed update is resolved.'
                : `All ${resolved} failed updates are resolved.`
            : counts(result);
    return {
        embeds: [
            new EmbedBuilder()
                .setTitle('Retry complete')
                .setDescription(description)
                .setColor(result.failedIds.length ? 'Orange' : 'Green'),
        ],
        components: [],
    };
}

export function privateFailures({ failures, failedIds, outcome }: BulkResult, cleanup: readonly RoleData[]) {
    const lines = failures.map(({ userId, problem }) => `${userMention(userId)} — ${describeProblem(problem, 1)}`);
    const more = failedIds.length - failures.length;
    if (more) lines.push(`And ${more} more.`);
    const retry = outcome !== 'settings-changed';
    if (retry && failures.some(({ problem }) => problem.error === 'update-failed' || problem.error === 'partial-update')) {
        lines.push('\nCheck **Manage Roles** and move Sir Goose above the affected roles before retrying.');
    }
    if (retry && cleanup.length)
        lines.push(`\nRetrying removes ${oldRoles(cleanup)} from verified members who still have ${cleanup.length === 1 ? 'it' : 'them'}.`);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        button('retry', `Retry ${count(failedIds.length, 'member')}`, cleanup.length ? ButtonStyle.Danger : ButtonStyle.Primary),
        button('done', 'Done')
    );
    return {
        embeds: [new EmbedBuilder().setColor('Orange').setTitle('Members to check').setDescription(lines.join('\n'))],
        components: retry ? [row] : [],
        allowedMentions: { parse: [] as const },
    };
}
