import {
    MessageFlags,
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
import { describeProblem, roleMentions } from '#util/roleMessages';
import { OverrideScope } from '#models/verificationOverride.model';
import { findActiveOverride } from '#services/verificationOverrides';
import { logger } from '#util/logger';
import { renderDeleteConfirmationScreen } from './verifyOverrideDelete';
import { catchUnknownMessage, waitForButton } from '#util/message';

export async function handleViewOverride(
    interaction: ChatInputCommandInteraction | StringSelectMenuInteraction,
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

        if (!override) {
            const embed = new EmbedBuilder()
                .setColor('Yellow')
                .setTitle(`No Verification Override Found`)
                .setThumbnail(targetUser.displayAvatarURL())
                .setDescription(`${targetUser} does not have a verification override in this guild.`)
                .addFields({
                    name: 'Expected verification roles',
                    value: roles,
                })
                .addFields({
                    name: 'Need to create an override?',
                    value: `Use ${inlineCode('/verifyoverride create')} to set a custom department or entrance year for this user.`,
                    inline: false,
                });

            await interaction.editReply({ embeds: [embed] });
            return;
        }

        // create detailed embed for override information
        const embed = new EmbedBuilder()
            .setColor('Blue')
            .setTitle(`Verification Override for ${targetUser.displayName}`)
            .setThumbnail(targetUser.displayAvatarURL());

        // Add override status and details
        embed.addFields(
            {
                name: 'Override Status',
                value: 'Active',
                inline: true,
            },
            {
                name: 'Department',
                value: inlineCode(override.department ?? '<not overridden>'),
                inline: true,
            },
            {
                name: 'Entrance Year',
                value: inlineCode(override.o365CreatedDate?.getUTCFullYear().toString() ?? '<not overridden>'),
                inline: true,
            }
        );

        // Add creator and creation date
        embed.addFields(
            {
                name: 'Created By',
                value: `<@${override.createdBy}>`,
                inline: true,
            },
            {
                name: 'Created Date',
                value: `<t:${Math.floor(override.createdAt.getTime() / 1000)}:F>`,
                inline: true,
            },
            {
                name: 'Expected verification roles',
                value: roles,
                inline: false,
            }
        );

        const deleteButton = new ButtonBuilder()
            .setCustomId(`verifyoverrideViewDelete_${targetUser.id}`)
            .setLabel('Delete Override')
            .setStyle(ButtonStyle.Danger);
        const buttonRow = new ActionRowBuilder<ButtonBuilder>().addComponents(deleteButton);

        const message = await interaction.editReply({ embeds: [embed], components: [buttonRow] });

        const choice = await waitForButton(message, interaction.user.id, 10);
        if (choice) await choice.deferReply({ flags: MessageFlags.Ephemeral });
        await interaction.editReply({ components: [] }).catch(catchUnknownMessage);
        if (choice) await renderDeleteConfirmationScreen(choice, targetUser, guild, override);
    } catch (error) {
        logger.error(error, 'Error in handleViewSubcommand');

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
