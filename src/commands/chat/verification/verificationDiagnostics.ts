import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, Guild, PermissionFlagsBits, userMention } from 'discord.js';
import { guildRoleRules } from '#services/guildRoleRules';
import type { AdminSyncPreview, AssignmentResult, SyncProblem } from '#services/roleAssignmentService';
import { GuildConfigCache } from '#util/guildConfigCache';
import { Modlog } from '#util/modlog';
import { describeProblem, invalidRuleDescription, roleChangePreview, roleMentions } from '#util/roleMessages';

const verificationOff = 'Verification is off. Enable it in `/config` → **Verification**.';

export const recheckMember = 'Run `/verifycheck` again and select this member.';

function nextStep(problem: SyncProblem): string {
    switch (problem.error) {
        case 'disabled':
            return verificationOff;
        case 'no-rules':
            return 'Set up verification roles with `/verifyrules`.';
        case 'invalid-rules':
            return `${invalidRuleDescription(problem)} Check \`/verifyrules\`.`;
        case 'banned':
            return 'An active ban prevents role updates.';
        case 'incomplete-profile':
            return 'Ask this member to run `/reverify` to finish linking their account.';
        case 'plan-changed':
            return `The preview changed. No roles were updated. ${recheckMember}`;
        case 'partial-update':
        case 'update-failed':
            return `${describeProblem(problem)} Check my role permissions. ${recheckMember}`;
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

export function syncReport(userId: string, result: AssignmentResult) {
    if (!result.success) return checkProblem(userId, result);
    return new EmbedBuilder()
        .setTitle('Roles synced')
        .setColor('Green')
        .setDescription(`Verification roles are up to date for ${userMention(userId)}.`);
}

export function memberReport(guild: Guild, userId: string, preview: AdminSyncPreview) {
    const { selection, desired, remove } = preview.value;
    const status = selection.kind === 'unverified' ? 'Unverified' : 'Verified for this server';
    const match = selection.kind === 'matched' ? ` · Matched rule #${selection.ruleIndex + 1}` : '';
    const override = preview.hasGuildOverride ? '\nServer override active' : '';
    const header = `${userMention(userId)} · **${status}**${match}${override}\n\n**Expected roles**\n${roleMentions(desired) || 'None'}\n\n`;
    const { text, files } = roleChangePreview(guild, [{ preview }], 4096 - header.length);
    const embed = new EmbedBuilder()
        .setTitle('Verification check')
        .setColor('Blue')
        .setDescription(header + text);
    if (remove.length) embed.setFooter({ text: 'Sync can remove roles that were assigned manually.' });
    const canSync = preview.value.add.length > 0 || remove.length > 0;
    const row = new ActionRowBuilder<ButtonBuilder>();
    if (canSync) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId('verifycheckSync')
                .setLabel('Sync roles')
                .setStyle(remove.length ? ButtonStyle.Danger : ButtonStyle.Primary)
        );
    }
    row.addComponents(
        new ButtonBuilder()
            .setCustomId('verifycheckOverride')
            .setLabel(preview.hasGuildOverride ? 'View override' : 'Create override')
            .setStyle(ButtonStyle.Secondary)
    );
    if (canSync) row.addComponents(new ButtonBuilder().setCustomId('verifycheckCancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary));
    return { canSync, reply: { embeds: [embed], files, components: [row] } };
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
