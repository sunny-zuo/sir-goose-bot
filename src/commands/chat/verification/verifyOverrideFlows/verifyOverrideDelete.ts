import { overrideAccessError } from './verifyOverrideAccess';
import {
    ChatInputCommandInteraction,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    ButtonStyle,
    User,
    ButtonInteraction,
    Guild,
} from 'discord.js';
import { assignGuildRoles, previewGuildRoles, RolePreview } from '#services/roleAssignmentService';
import { describeProblem, overrideDetails, overrideRoleChanges, roleMentions } from '#util/roleMessages';
import { OverrideScope } from '#models/verificationOverride.model';
import { deleteOverride, findActiveOverride } from '#services/verificationOverrides';
import { isDeepStrictEqual } from 'node:util';
import { Modlog } from '#util/modlog';
import { logger } from '#util/logger';
import { catchUnknownMessage, waitForButton } from '#util/message';

export async function handleDeleteOverride(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    targetUser: User,
    guild: Guild
): Promise<void> {
    try {
        const override = await findActiveOverride({ scope: OverrideScope.GUILD, guildId: guild.id }, targetUser.id);

        if (!override) {
            await interaction.editReply({
                content: `${targetUser} has no verification override in this server.`,
                embeds: [],
                components: [],
            });
            return;
        }
        const details = overrideDetails(override.department, override.o365CreatedDate?.getUTCFullYear());
        const change = { kind: 'delete', id: override._id.toString() } as const;
        const preview = await previewGuildRoles(guild, targetUser.id, change);
        if (!preview.success && preview.error === 'lookup-failed') {
            await interaction.editReply({ content: describeProblem(preview), embeds: [], components: [], attachments: [] });
            return;
        }

        const { text, files } = overrideRoleChanges(guild, [{ preview }], 1024);
        const embed = new EmbedBuilder()
            .setColor('Orange')
            .setTitle('Delete server override?')
            .setThumbnail(targetUser.displayAvatarURL())
            .setDescription(`Review the roles ${targetUser} will gain or lose when you remove this override.`)
            .addFields(
                {
                    name: 'Current override',
                    value: details,
                    inline: false,
                },
                {
                    name: 'Role changes after deletion',
                    value: text,
                    inline: false,
                }
            );

        const confirmButton = new ButtonBuilder()
            .setCustomId(`verifyoverrideDeleteConfirm_${targetUser.id}`)
            .setLabel('Delete override')
            .setStyle(ButtonStyle.Danger);

        const cancelButton = new ButtonBuilder()
            .setCustomId(`verifyoverrideDeleteCancel_${targetUser.id}`)
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Secondary);

        const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(confirmButton, cancelButton);

        const message = await interaction.editReply({ embeds: [embed], components: [buttons], files });

        const choice = await waitForButton(message, interaction.user.id, 10);
        if (!choice) {
            await interaction
                .editReply({ content: 'Override deletion expired. No changes were made.', embeds: [], components: [], attachments: [] })
                .catch(catchUnknownMessage);
            return;
        }
        await choice.deferUpdate();
        const cancel = (content: string) => choice.editReply({ content, embeds: [], components: [], attachments: [] });
        if (choice.customId !== `verifyoverrideDeleteConfirm_${targetUser.id}`) {
            await cancel('Override deletion cancelled. No changes were made.');
            return;
        }
        const error = await overrideAccessError(choice);
        if (error) {
            await cancel(error);
            return;
        }
        if (!isDeepStrictEqual(preview, await previewGuildRoles(guild, targetUser.id, change))) {
            await cancel('The expected roles changed. Review the new preview before deleting this override.');
            return;
        }
        if (!(await deleteOverride(override, choice.user.id))) {
            await cancel('This override has already been deleted.');
            return;
        }
        // An override can be revoked even for a member who left the server.
        // Only sync immediately when the moderator reviewed a valid role plan.
        const result = preview.success ? await assignGuildRoles(guild, targetUser.id, { kind: 'override' }) : preview;
        await reportDeletion(choice, targetUser, guild, details, result);
    } catch (error) {
        logger.error(error, 'Could not delete server override');

        await interaction.editReply({
            embeds: [new EmbedBuilder().setColor('Red').setDescription('An unexpected error occurred. Please try again later.')],
            components: [],
            attachments: [],
        });
    }
}

async function reportDeletion(
    interaction: ButtonInteraction,
    targetUser: User,
    guild: Guild,
    details: string,
    result: RolePreview
): Promise<void> {
    let status = result.success ? `Current verification roles: ${roleMentions(result.value.desired) || 'none'}.` : describeProblem(result);
    // Once the override is gone this member may no longer be eligible for bulk sync.
    if (!result.success && result.error !== 'not-a-member' && result.error !== 'bot') {
        status += ' Check this member’s roles manually.';
    }
    await Modlog.logUserAction(
        guild,
        interaction.user,
        `Verification override deleted for ${targetUser} by ${interaction.user}.\n${details}\n${status}`,
        'Orange'
    ).catch((error) => logger.warn(error, 'Failed to log override deletion'));

    const embed = new EmbedBuilder()
        .setColor(result.success ? 'Green' : 'Orange')
        .setTitle('Override deleted')
        .setThumbnail(targetUser.displayAvatarURL())
        .setDescription(`The verification override for ${targetUser} has been deleted.`)
        .addFields({ name: 'Deleted override', value: details }, { name: 'Role update', value: status });
    await interaction.editReply({ embeds: [embed], components: [], attachments: [] });
}
