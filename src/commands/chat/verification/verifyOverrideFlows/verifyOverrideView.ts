import {
    ButtonInteraction,
    ChatInputCommandInteraction,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    ButtonStyle,
    inlineCode,
    User,
    Guild,
    StringSelectMenuInteraction,
} from 'discord.js';
import { previewGuildRoles } from '#services/roleAssignmentService';
import { describeProblem, overrideDetails, roleMentions } from '#util/roleMessages';
import { OverrideScope } from '#models/verificationOverride.model';
import { findActiveOverride } from '#services/verificationOverrides';
import { logger } from '#util/logger';
import { overrideAccessError } from './verifyOverrideAccess';
import { handleDeleteOverride } from './verifyOverrideDelete';
import { catchUnknownMessage, waitForButton } from '#util/message';

export async function handleViewOverride(
    interaction: ChatInputCommandInteraction | StringSelectMenuInteraction | ButtonInteraction,
    targetUser: User,
    guild: Guild
): Promise<void> {
    try {
        const [override, preview] = await Promise.all([
            findActiveOverride({ scope: OverrideScope.GUILD, guildId: guild.id }, targetUser.id),
            previewGuildRoles(guild, targetUser.id),
        ]);
        const roles = preview.success
            ? roleMentions(preview.value.desired) || 'No roles match the current rules.'
            : describeProblem(preview);

        const embed = new EmbedBuilder()
            .setTitle(`Server override for ${targetUser.displayName}`)
            .setThumbnail(targetUser.displayAvatarURL())
            .setColor(override ? 'Blue' : 'Yellow')
            .addFields({ name: 'Expected verification roles', value: roles });
        if (!override) {
            embed.setDescription(`${targetUser} has no override in this server. Use ${inlineCode('/verifyoverride create')} to add one.`);
            await interaction.editReply({ embeds: [embed] });
            return;
        }

        const details = overrideDetails(override.department, override.o365CreatedDate?.getUTCFullYear());
        embed.setDescription(
            `${targetUser}\n${details}\n\nCreated by <@${override.createdBy}> <t:${Math.floor(override.createdAt.getTime() / 1000)}:R>.`
        );
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId('verifyoverrideViewDelete').setLabel('Review deletion').setStyle(ButtonStyle.Danger)
        );
        const message = await interaction.editReply({ embeds: [embed], components: [row] });
        const choice = await waitForButton(message, interaction.user.id, 10);
        if (choice?.customId !== 'verifyoverrideViewDelete') {
            await interaction.editReply({ components: [] }).catch(catchUnknownMessage);
            return;
        }
        await choice.deferUpdate();
        const error = await overrideAccessError(choice);
        if (error) {
            await choice.editReply({ content: error, embeds: [], components: [] });
            return;
        }
        await handleDeleteOverride(choice, targetUser, guild);
    } catch (error) {
        logger.error({ err: error }, 'Error in handleViewSubcommand');

        await interaction
            .editReply({
                embeds: [
                    new EmbedBuilder()
                        .setColor('Red')
                        .setDescription('An error occurred while viewing the verification override. Please try again later.'),
                ],
            })
            .catch(catchUnknownMessage);
    }
}
