import { ButtonBuilder, EmbedBuilder, ButtonStyle, ButtonInteraction, Guild, ModalSubmitInteraction } from 'discord.js';
import { assignGuildRoles, previewGuildRoles, RolePreview } from '#services/roleAssignmentService';
import { describeProblem, overrideDetails, roleChangePreview } from '#util/roleMessages';
import { logger } from '#util/logger';
import { OverrideScope } from '#models/verificationOverride.model';
import { createOverrides } from '#services/verificationOverrides';
import { isDeepStrictEqual } from 'node:util';
import { Modlog } from '#util/modlog';
import { catchUnknownMessage } from '#util/message';
import { clearOverridePrompt, overrideButtons, reviewAgain, showOverridePrompt } from './verifyOverridePrompt';
import { OverrideDraft, overrideForm } from './verifyOverrideForm';

export async function reviewOverride(
    interaction: ModalSubmitInteraction | ButtonInteraction,
    guild: Guild,
    draft: OverrideDraft
): Promise<void> {
    const { plans, ...prompt } = await reviewPrompt(guild, draft);
    const choice = await showOverridePrompt(interaction, prompt);
    if (!choice) return;
    if (choice.customId === 'verifyoverrideEdit') {
        await choice.showModal(overrideForm(draft));
        // Each submission has its own private preview. Retire the previous confirmation and file.
        await interaction.deleteReply().catch(catchUnknownMessage);
        return;
    }
    if (choice.customId === 'verifyoverrideConfirmCreate' && plans) {
        await saveOverrides(choice, draft, plans);
    }
}

function proposedPlans(guild: Guild, { users, values }: OverrideDraft) {
    return Promise.all(users.map((user) => previewGuildRoles(guild, user.id, { kind: 'create', values })));
}

async function reviewPrompt(guild: Guild, draft: OverrideDraft) {
    const { users, values } = draft;
    const hasValues = values.department !== undefined || values.entranceYear !== undefined;
    const plans = hasValues ? await proposedPlans(guild, draft) : [];
    const issues: string[] = [];
    if (!hasValues) issues.push('Choose a department, an entrance year or both.');
    for (const [index, plan] of plans.entries()) {
        if (!plan.success) {
            issues.push(`${users[index]} — ${describeProblem(plan, users.length === 1 ? 5 : 1)}`);
        } else if (plan.value.selection.kind === 'unverified') {
            issues.push(`${users[index]} — Select both a department and an entrance year for this member.`);
        }
    }

    const edit = new ButtonBuilder().setCustomId('verifyoverrideEdit').setLabel('Edit').setStyle(ButtonStyle.Secondary);
    if (issues.length) {
        const embed = new EmbedBuilder().setColor('Red').setTitle('Check your override').setDescription(issues.join('\n'));
        return { plans: null, embeds: [embed], components: [overrideButtons(edit)] };
    }

    const details = overrideDetails(values.department, values.entranceYear);
    const changes = plans.map((preview, index) => ({ user: users[index], preview }));
    const { text, files } = roleChangePreview(guild, changes, 4096 - details.length - 2);
    const embed = new EmbedBuilder()
        .setColor('Orange')
        .setTitle('Review server override')
        .setDescription(`${details}\n\n${text}`)
        .setFooter({ text: 'Applies only in this server. Overrides stay active after rejoining until an admin deletes them.' });
    const create = new ButtonBuilder().setCustomId('verifyoverrideConfirmCreate').setLabel('Create').setStyle(ButtonStyle.Success);
    return { plans, embeds: [embed], components: [overrideButtons(create, edit)], files };
}

async function saveOverrides(interaction: ButtonInteraction<'cached'>, draft: OverrideDraft, approved: RolePreview[]) {
    await interaction.deferUpdate();
    const { users, values } = draft;
    const { guild } = interaction;
    const current = await proposedPlans(guild, draft);
    if (!current.every((preview) => preview.success) || !isDeepStrictEqual(approved, current)) {
        const retry = await reviewAgain(interaction, 'The members or expected roles changed. No overrides were created.');
        if (retry) await reviewOverride(retry, guild, draft);
        return;
    }
    const created = await createOverrides(
        { guildId: guild.id, scope: OverrideScope.GUILD },
        users.map((user) => user.id),
        interaction.user.id,
        values
    );
    if (!created) {
        await interaction.editReply(
            clearOverridePrompt(
                'An override already exists or is being created for one of these members. Check `/verifyoverride list` and try again.'
            )
        );
        return;
    }

    const details = overrideDetails(values.department, values.entranceYear);
    const issues: string[] = [];
    const unmatched = [];
    for (const [index, user] of users.entries()) {
        const result = await assignGuildRoles(guild, user.id, { kind: 'create-override', approved: current[index].value });
        if (!result.success) issues.push(`${user} — ${describeProblem(result, users.length === 1 ? 5 : 1)}`);
        else if (result.value.selection.kind === 'no-match') unmatched.push(user);
        await Modlog.logUserAction(
            guild,
            interaction.user,
            `Verification override created for ${user} by ${interaction.user}.\n${details}`
        ).catch((error) => logger.warn({ err: error }, 'Failed to log override creation'));
    }
    const status = [];
    if (issues.length) status.push(`I couldn’t sync all roles. Check the affected members in Discord.\n${issues.join('\n')}`);
    if (unmatched.length)
        status.push(
            `No verification rules matched ${users.length === 1 ? 'this member' : unmatched.join(', ')}. Check \`/verifyrules\` if you expected a role.`
        );
    if (!status.length) status.push('Roles are up to date.');
    const embed = new EmbedBuilder()
        .setColor(issues.length ? 'Orange' : 'Green')
        .setDescription(
            `Created ${users.length === 1 ? 'an override' : 'overrides'} for ${users.join(', ')}.\n${details}\n\n${status.join('\n\n')}`
        );
    await interaction.editReply({ embeds: [embed], components: [], attachments: [] });
}
