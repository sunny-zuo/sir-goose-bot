import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import {
    ChatInputCommandInteraction,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    ButtonStyle,
    inlineCode,
    User,
    ButtonInteraction,
    Guild,
} from 'discord.js';
import { assignGuildRoles, previewGuildRoles, RolePreview } from '#services/roleAssignmentService';
import { describeProblem, overrideRoleChanges, roleMentions } from '#util/roleMessages';
import { VerificationOverride, OverrideScope } from '#models/verificationOverride.model';
import { deleteOverride, findActiveOverride } from '#services/verificationOverrides';
import { isDeepStrictEqual } from 'util';
import { Modlog } from '#util/modlog';
import { logger } from '#util/logger';
import { HydratedDocument } from 'mongoose';
import { catchUnknownMessage, waitForButton } from '#util/message';

export async function handleDeleteOverride(interaction: ChatInputCommandInteraction, targetUser: User, guild: Guild): Promise<void> {
    try {
        const override = await findActiveOverride({ scope: OverrideScope.GUILD, guildId: guild.id }, targetUser.id);

        // exit early if no override exists to delete
        if (!override) {
            const embed = new EmbedBuilder()
                .setColor('Red')
                .setTitle('No Override Found')
                .setThumbnail(targetUser.displayAvatarURL())
                .setDescription(`${targetUser} does not have a verification override in this guild to delete.`)
                .addFields({
                    name: 'Want to create a new override?',
                    value: `Use ${inlineCode('/verifyoverride create')} to create a new override for this user.`,
                    inline: false,
                });

            await interaction.editReply({ embeds: [embed] }).catch(catchUnknownMessage);
            return;
        }

        await renderDeleteConfirmationScreen(interaction, targetUser, guild, override);
    } catch (error) {
        logger.error(error, 'Error in handleDeleteOverride');

        await interaction
            .editReply({
                embeds: [
                    new EmbedBuilder()
                        .setColor('Red')
                        .setDescription('An error occurred while processing the delete request. Please try again later.'),
                ],
            })
            .catch(catchUnknownMessage);
    }
}

export async function renderDeleteConfirmationScreen(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    targetUser: User,
    guild: Guild,
    override: HydratedDocument<VerificationOverride>
): Promise<void> {
    try {
        const change = { kind: 'delete', id: override._id.toString() } as const;
        const preview = await previewGuildRoles(guild, targetUser.id, change);
        if (!preview.success && preview.error === 'lookup-failed') {
            await interaction.editReply({ content: describeProblem(preview), embeds: [], components: [], attachments: [] });
            return;
        }

        const { text, files } = overrideRoleChanges(guild, [{ preview }], 1024);
        const embed = new EmbedBuilder()
            .setColor('Orange')
            .setTitle('Confirm Override Deletion')
            .setThumbnail(targetUser.displayAvatarURL())
            .setDescription(
                `⚠️ **Warning:** You are about to delete the verification override for ${targetUser}. This action cannot be undone.`
            )
            .addFields(
                {
                    name: 'Current Override',
                    value: `Department: ${inlineCode(override.department ?? '<not overridden>')}\nEntrance Year: ${inlineCode(
                        override.o365CreatedDate?.getUTCFullYear().toString() ?? '<not overridden>'
                    )}`,
                    inline: false,
                },
                {
                    name: 'Role Changes After Deletion',
                    value: text,
                    inline: false,
                }
            );

        const confirmButton = new ButtonBuilder()
            .setCustomId(`verifyoverrideDeleteConfirm_${targetUser.id}`)
            .setLabel('Confirm Delete')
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
        if (!choice.memberPermissions?.has(VERIFICATION_ADMIN_PERMISSIONS)) {
            await cancel('You no longer have permission to delete overrides.');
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
        await reportDeletion(choice, targetUser, guild, override, result);
    } catch (error) {
        logger.error(error, 'Error in renderDeleteConfirmationScreen');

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
    override: HydratedDocument<VerificationOverride>,
    result: RolePreview
): Promise<void> {
    let status = result.success ? `Current verification roles: ${roleMentions(result.value.desired) || 'none'}.` : describeProblem(result);
    // Once the override is gone this member may no longer be eligible for bulk sync.
    if (!result.success && result.error !== 'not-a-member' && result.error !== 'bot') {
        status += ' Check this member’s roles manually.';
    }
    const details = `Department: ${inlineCode(override.department ?? '<not overridden>')}\nEntrance year: ${inlineCode(
        override.o365CreatedDate?.getUTCFullYear().toString() ?? '<not overridden>'
    )}`;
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
