import { EmbedBuilder, Guild, PermissionFlagsBits, userMention } from 'discord.js';
import { guildRoleRules } from '#services/guildRoleRules';
import type { SyncProblem } from '#services/roleAssignmentService';
import type { RolePlan } from '#src/verification/roles';
import type { ResultSuccess } from '#types/index';
import { GuildConfigCache } from '#util/guildConfigCache';
import { Modlog } from '#util/modlog';
import { describeProblem, roleChangePreview, roleMentions } from '#util/roleMessages';

const verificationOff = 'Verification is off. Enable it in `/config` → **Verification**.';

function nextStep(problem: SyncProblem): string {
    switch (problem.error) {
        case 'disabled':
            return verificationOff;
        case 'no-rules':
            return 'Set up verification roles with `/verifyrules`.';
        case 'banned':
            return 'An active ban prevents role updates.';
        case 'incomplete-profile':
            return 'Ask this member to run `/reverify` to finish linking their account.';
        case 'plan-changed':
            return 'The preview changed. No roles were updated. Run `/verifycheck` again to review the changes.';
        case 'partial-update':
        case 'update-failed':
            return `${describeProblem(problem)} Check my role permissions and run \`/verifycheck\` again.`;
        default:
            return describeProblem(problem);
    }
}

export function checkProblem(userId: string, problem: SyncProblem) {
    return new EmbedBuilder()
        .setTitle('Verification check')
        .setColor('Orange')
        .setDescription(`${userMention(userId)}\n\n${nextStep(problem)}`);
}

export function memberReport(guild: Guild, userId: string, preview: ResultSuccess<RolePlan>) {
    const { selection, desired, remove } = preview.value;
    const status = selection.kind === 'unverified' ? 'Unverified' : 'Verified for this server';
    const match = selection.kind === 'matched' ? ` · Matched rule #${selection.ruleIndex + 1}` : '';
    const header = `${userMention(userId)} · **${status}**${match}\n\n**Expected roles**\n${roleMentions(desired) || 'None'}\n\n`;
    const { text, files } = roleChangePreview(guild, [{ preview }], 4096 - header.length);
    const embed = new EmbedBuilder()
        .setTitle('Verification check')
        .setColor('Blue')
        .setDescription(header + text);
    if (remove.length) embed.setFooter({ text: 'Sync can remove roles that were assigned manually.' });
    return { embeds: [embed], files };
}

export async function serverReport(guild: Guild) {
    const config = await GuildConfigCache.fetchConfig(guild.id, true);
    const embed = new EmbedBuilder().setTitle('Verification setup');
    if (!config.enableVerification) {
        return embed.setColor('Blue').setDescription(verificationOff);
    }

    const roles = await guild.roles.fetch();
    const rules = guildRoleRules(config, roles);
    const me = guild.members.me;
    const issues: string[] = [];
    if (!rules.success) issues.push(nextStep(rules));
    // Restricted roles already include instructions to check Manage Roles.
    const restricted = !rules.success && rules.error === 'unmanageable-roles' && rules.restricted.length > 0;
    if (!restricted && !me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
        issues.push('Give Sir Goose **Manage Roles** to update verification roles.');
    }
    const rename = config.verificationRules?.renameType;
    if ((rename === 'FIRST_NAME' || rename === 'FULL_NAME') && !me?.permissions.has(PermissionFlagsBits.ManageNicknames)) {
        issues.push('Give Sir Goose **Manage Nicknames** to update nicknames during verification.');
    }
    if (config.enableModlog) {
        const channel = await Modlog.fetchModlogChannel(guild);
        const permissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
        if (!me || !channel?.permissionsFor(me).has(permissions)) {
            issues.push(
                'Check the moderation log channel in `/config`. I need **View Channel**, **Send Messages** and **Embed Links** there.'
            );
        }
    }
    if (issues.length) return embed.setColor('Orange').setDescription(issues.join('\n\n'));
    return embed.setColor('Green').setDescription('Verification is on. The rules are valid and I can manage all configured roles.');
}
