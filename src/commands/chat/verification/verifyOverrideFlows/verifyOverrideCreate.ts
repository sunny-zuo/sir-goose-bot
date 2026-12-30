import { ActionRowBuilder, ButtonBuilder, EmbedBuilder, ButtonStyle, ButtonInteraction, Guild, ModalSubmitInteraction } from 'discord.js';
import { assignGuildRoles, previewGuildRoles, RolePreview } from '#services/roleAssignmentService';
import { describeProblem, overrideDetails, overrideRoleChanges } from '#util/roleMessages';
import { logger } from '#util/logger';
import { OverrideScope } from '#models/verificationOverride.model';
import { createOverrides } from '#services/verificationOverrides';
import { isDeepStrictEqual } from 'node:util';
import { Modlog } from '#util/modlog';
import { catchUnknownMessage, waitForButton } from '#util/message';
import { overrideAccessError } from './verifyOverrideAccess';
import { OverrideDraft, overrideForm } from './verifyOverrideForm';

export async function reviewOverride(interaction: ModalSubmitInteraction, guild: Guild, draft: OverrideDraft) {
    const { plans, ...prompt } = await reviewPrompt(guild, draft);
    const message = await interaction.editReply(prompt);
    const choice = await waitForButton(message, interaction.user.id, 10);
    if (!choice) {
        await interaction
            .editReply({ content: 'Override creation expired. No changes were made.', embeds: [], components: [], attachments: [] })
            .catch(catchUnknownMessage);
        return;
    }
    if (choice.customId === 'verifyoverrideCancel') {
        await choice.update({ content: 'Override cancelled. No changes were made.', embeds: [], components: [], attachments: [] });
        return;
    }
    const error = await overrideAccessError(choice);
    if (error) {
        await choice.update({ content: error, embeds: [], components: [], attachments: [] });
        return;
    }
    if (choice.customId === 'verifyoverrideEdit') {
        await choice.showModal(overrideForm(draft));
        // Each submission has its own private preview. Retire the previous confirmation and file.
        await interaction.deleteReply().catch(catchUnknownMessage);
        return;
    }
    if (choice.customId === 'verifyoverrideConfirmCreate' && plans && choice.inCachedGuild()) {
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

    const buttons = new ActionRowBuilder<ButtonBuilder>();
    const edit = new ButtonBuilder().setCustomId('verifyoverrideEdit').setLabel('Edit').setStyle(ButtonStyle.Secondary);
    const cancel = new ButtonBuilder().setCustomId('verifyoverrideCancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary);
    if (issues.length) {
        const embed = new EmbedBuilder().setColor('Red').setTitle('Check your override').setDescription(issues.join('\n'));
        return { plans: null, embeds: [embed], components: [buttons.addComponents(edit, cancel)] };
    }

    const details = overrideDetails(values.department, values.entranceYear);
    const changes = plans.map((preview, index) => ({ user: users[index], preview }));
    const { text, files } = overrideRoleChanges(guild, changes, 4096 - details.length - 2);
    const embed = new EmbedBuilder()
        .setColor('Orange')
        .setTitle('Review server override')
        .setDescription(`${details}\n\n${text}`)
        .setFooter({ text: 'Applies only in this server. Overrides stay active after rejoining until an admin deletes them.' });
    const create = new ButtonBuilder().setCustomId('verifyoverrideConfirmCreate').setLabel('Create').setStyle(ButtonStyle.Success);
    return { plans, embeds: [embed], components: [buttons.addComponents(create, edit, cancel)], files };
}

async function saveOverrides(interaction: ButtonInteraction<'cached'>, draft: OverrideDraft, approved: RolePreview[]) {
    await interaction.deferUpdate();
    const { users, values } = draft;
    const { guild } = interaction;
    const cancel = (content: string) => interaction.editReply({ content, embeds: [], components: [], attachments: [] });
    if (!isDeepStrictEqual(approved, await proposedPlans(guild, draft))) {
        await cancel('The members or expected roles changed. No overrides were created. Review the new preview and try again.');
        return;
    }
    const created = await createOverrides(
        { guildId: guild.id, scope: OverrideScope.GUILD },
        users.map((user) => user.id),
        interaction.user.id,
        values
    );
    if (!created) {
        await cancel('An override already exists or is being created for one of these users. Review the users and try again.');
        return;
    }

    const details = overrideDetails(values.department, values.entranceYear);
    const issues: string[] = [];
    for (const user of users) {
        const result = await assignGuildRoles(guild, user.id, { kind: 'override' });
        if (!result.success) issues.push(`${user} — ${describeProblem(result, users.length === 1 ? 5 : 1)}`);
        else if (result.value.selection.kind === 'unverified')
            issues.push(`${user} — This override no longer supplies a complete profile. Review the department and entrance year.`);
        await Modlog.logUserAction(
            guild,
            interaction.user,
            `Verification override created for ${user} by ${interaction.user}.\n${details}`
        ).catch((error) => logger.warn(error, 'Failed to log override creation'));
    }
    const status = issues.length ? `Some roles could not be synced:\n${issues.join('\n')}` : 'Roles are up to date.';
    const embed = new EmbedBuilder()
        .setColor(issues.length ? 'Orange' : 'Green')
        .setDescription(`Created ${users.length === 1 ? 'an override' : 'overrides'} for ${users.join(', ')}.\n${details}\n\n${status}`);
    await interaction.editReply({ embeds: [embed], components: [], attachments: [] });
}
