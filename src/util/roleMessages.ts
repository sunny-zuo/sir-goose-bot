import { codeBlock, EmbedBuilder, Guild, inlineCode, roleMention, User } from 'discord.js';
import type { GuildConfig } from '#models/guildConfig.model';
import { VERIFICATION_GUIDE_URL } from './constants';
import { serializeVerificationRules } from './verificationRules';
import type { RolePreview, SyncProblem, assignAllRoles } from '#services/roleAssignmentService';

export const verificationSetupHint = `Looking to enable verification? [Read the guide.](${VERIFICATION_GUIDE_URL})`;

export const roleManagementNotice =
    'Sir Goose can remove these roles even if a moderator assigned them. Use a separate role for exceptions.';

const problems = {
    disabled: 'Verification is disabled in this server.',
    'settings-changed': 'Verification settings changed. Review the rules and try again.',
    'plan-changed': 'The expected roles changed after confirmation.',
    'no-rules': 'This server has no verification rules configured.',
    'not-a-member': 'This user is outside the server. Their roles will sync if they rejoin.',
    bot: 'Bot accounts are skipped.',
    unverified: 'This server has no roles configured for unverified members.',
    banned: 'An active ban prevents role updates. Contact a server admin to appeal.',
    'existing-override': 'This user already has a server override. View or delete it with `/verifyoverride` first.',
    'incomplete-profile': 'The linked profile is incomplete. Try `/reverify` or contact support.',
    'lookup-failed': 'I could not load the data needed to sync roles. Try again later.',
};

const fieldLabels = {
    rules: 'rule list',
    matchType: 'department match',
    department: 'department',
    yearMatch: 'year condition',
    year: 'entrance year',
    roles: 'role list',
    'unverified.roles': 'unverified role list',
};

export function invalidRuleDescription({ ruleIndex, field }: Extract<SyncProblem, { error: 'invalid-rules' }>): string {
    const where = ruleIndex === undefined ? 'Verification settings' : `Rule #${ruleIndex + 1}`;
    return `${where} — invalid ${fieldLabels[field]}.`;
}

export function describeProblem(problem: SyncProblem, limit = 5): string {
    switch (problem.error) {
        case 'invalid-rules':
            return `${invalidRuleDescription(problem)} Ask an admin to check ${inlineCode('/verifyrules')}.`;
        case 'unmanageable-roles': {
            const { missing, restricted } = problem;
            const lines: string[] = [];
            if (missing.length) {
                // Deleted roles no longer resolve as Discord mentions.
                const names = missing.slice(0, limit).map(({ name, id }) => `${inlineCode(name || 'Unknown role')} (${id})`);
                const more = missing.length > limit ? ` and ${missing.length - limit} more` : '';
                lines.push(
                    `Missing role${missing.length === 1 ? '' : 's'}: ${names.join(', ')}${more}. Check ${inlineCode('/verifyrules')}.`
                );
            }
            if (restricted.length) {
                lines.push(
                    `I can’t manage ${roleMentions(restricted, limit)}. Check **Manage Roles** and move Sir Goose above the listed roles.`
                );
            }
            return lines.join('\n');
        }
        case 'update-failed':
        case 'partial-update': {
            const prefix = problem.error === 'partial-update' ? 'Some roles changed. ' : '';
            return `${prefix}I couldn’t ${problem.action} <@&${problem.roleId}>.`;
        }
        default:
            return problems[problem.error];
    }
}

export function roleMentions(ids: readonly string[], limit = 15): string {
    const mentions = ids.slice(0, limit).map(roleMention).join(', ');
    return ids.length > limit ? `${mentions} and ${ids.length - limit} more` : mentions;
}

function describePlan(result: RolePreview, formatRole: (id: string) => string): string {
    if (!result.success) return describeProblem(result);
    const { add, remove, selection } = result.value;
    const lines = [];
    if (selection.kind === 'no-match') lines.push('No verification rule matches.');
    if (add.length) lines.push(`Add ${add.map(formatRole).join(', ')}.`);
    if (remove.length) lines.push(`Remove ${remove.map(formatRole).join(', ')}.`);
    if (!add.length && !remove.length) lines.push('No role changes.');
    return lines.join(' ');
}

export function overrideDetails(department: string | undefined, entranceYear: number | undefined) {
    return `Department: ${inlineCode(department ?? 'Unchanged')}\nEntrance year: ${inlineCode(entranceYear?.toString() ?? 'Unchanged')}`;
}

export function roleChangePreview(guild: Guild, changes: { user?: User; preview: RolePreview }[], limit: number) {
    const text = changes.map(({ user, preview }) => (user ? `${user} — ` : '') + describePlan(preview, roleMention)).join('\n');
    if (text.length <= limit) return { text };

    // Keep the full change list available in the same private confirmation.
    const roleName = (id: string) => `${guild.roles.cache.get(id)?.name ?? 'Role'} (${id})`;
    const details = changes.map(({ user, preview }) => {
        const member = user ? `${user.username} (${user.id})\n` : '';
        return member + describePlan(preview, roleName);
    });
    return {
        text: 'Review the full list of role changes in the attached file before confirming.',
        files: [{ name: 'verification-role-changes.txt', attachment: Buffer.from(details.join('\n\n')) }],
    };
}

type SyncSummary = Awaited<ReturnType<typeof assignAllRoles>>;

function serverList(servers: readonly string[]): string {
    // Server names can contain Markdown. Keep each name inside a single code span.
    const names = servers.slice(0, 5).map((name) => inlineCode(name.replace(/`/g, "'").replace(/\s+/g, ' ')));
    const more = servers.length - names.length;
    if (more) return `${names.join(', ')} and ${more} more`;
    if (names.length < 3) return names.join(' and ');
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function memberSyncSummary({ changed, unchanged, blocked, failed, noMatch, affectedServers }: SyncSummary): string {
    const issues: string[] = [];
    if (affectedServers.length) {
        const where = affectedServers.length === 1 ? 'there' : 'in each server';
        issues.push(`I couldn’t update your roles in ${serverList(affectedServers)}.\nRun ${inlineCode('/verify')} ${where} for details.`);
    }
    if (failed + blocked > affectedServers.length) issues.push('I couldn’t check all your servers. Try `/verify` again in a few minutes.');
    if (issues.length) return issues.join('\n\n');
    if (!changed && !unchanged) {
        return `You’re not in any servers that use Sir Goose for verification.\nSetting up your own server? [Read the setup guide](${VERIFICATION_GUIDE_URL}).`;
    }
    if (noMatch === changed + unchanged) return 'No roles matched your profile. Ask a server admin if you expected a role.';
    return 'Your verification roles are up to date.';
}

export function syncSummary(summary: SyncSummary): string {
    const { changed, unchanged, blocked, failed, noMatch } = summary;
    if (!changed && !unchanged && !blocked && !failed) return 'There were no enabled servers to sync for this account.';
    const details = noMatch ? ` No verification rule matched in ${noMatch} server(s).` : '';
    return `Servers updated: ${changed}. Already current: ${unchanged}. Blocked: ${blocked}. Failed: ${failed}.${details}`;
}

export function verificationRulesMessage(config: GuildConfig) {
    const status = config.enableVerification ? 'enabled.' : 'disabled. Enable it with `/config`.';
    const intro = `Verification is ${status} [Create or modify a ruleset](https://sebot.sunnyzuo.com/).`;
    const json = serializeVerificationRules(config.verificationRules);
    const description = `${intro}\n${json ? codeBlock(json) : 'No verification rules are configured.'}`;
    const embed = new EmbedBuilder().setColor('Blue').setTitle('Verification Rules').setFooter({ text: roleManagementNotice });
    if (description.length <= 4096 && !json.includes('```')) return { embeds: [embed.setDescription(description)] };
    return {
        embeds: [embed.setDescription(`${intro}\nThe complete ruleset is attached as JSON.`)],
        files: [{ attachment: Buffer.from(json), name: 'verification-rules.json' }],
    };
}
