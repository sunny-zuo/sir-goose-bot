import { ChatInputCommandInteraction, ButtonBuilder, EmbedBuilder, ButtonStyle, User, ButtonInteraction, Guild } from 'discord.js';
import { assignGuildRoles, previewGuildRoles, RolePreview } from '#services/roleAssignmentService';
import { describeProblem, overrideDetails, overrideRoleChanges, roleMentions } from '#util/roleMessages';
import { OverrideScope } from '#models/verificationOverride.model';
import { deleteOverride, findActiveOverride } from '#services/verificationOverrides';
import { isDeepStrictEqual } from 'node:util';
import { Modlog } from '#util/modlog';
import { logger } from '#util/logger';
import { clearOverridePrompt, overrideButtons, reviewAgain, showOverridePrompt } from './verifyOverridePrompt';

export async function handleDeleteOverride(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    targetUser: User,
    guild: Guild
): Promise<void> {
    try {
        const override = await findActiveOverride({ scope: OverrideScope.GUILD, guildId: guild.id }, targetUser.id);

        if (!override) {
            await interaction.editReply(clearOverridePrompt(`${targetUser} has no verification override in this server.`));
            return;
        }
        const details = overrideDetails(override.department, override.o365CreatedDate?.getUTCFullYear());
        const change = { kind: 'delete', id: override._id.toString() } as const;
        const preview = await previewGuildRoles(guild, targetUser.id, change);
        if (!preview.success && preview.error === 'lookup-failed') {
            await interaction.editReply(clearOverridePrompt(describeProblem(preview)));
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
            .setCustomId('verifyoverrideDeleteConfirm')
            .setLabel('Delete override')
            .setStyle(ButtonStyle.Danger);

        const choice = await showOverridePrompt(interaction, {
            embeds: [embed],
            components: [overrideButtons(confirmButton)],
            files,
        });
        if (choice?.customId !== 'verifyoverrideDeleteConfirm') return;
        await choice.deferUpdate();
        if (!isDeepStrictEqual(preview, await previewGuildRoles(guild, targetUser.id, change))) {
            const retry = await reviewAgain(choice, 'The expected roles changed. I didn’t delete this override.');
            if (retry) await handleDeleteOverride(retry, targetUser, guild);
            return;
        }
        if (!(await deleteOverride(override, choice.user.id))) {
            await choice.editReply(clearOverridePrompt('This override has already been deleted.'));
            return;
        }
        // An override can be revoked even for a member who left the server.
        // Only sync immediately when the moderator reviewed a valid role plan.
        const result = preview.success
            ? await assignGuildRoles(guild, targetUser.id, { kind: 'delete-override', approved: preview.value })
            : preview;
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
