import {
    MessageFlags,
    ChatInputCommandInteraction,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ButtonStyle,
    inlineCode,
    Guild,
    StringSelectMenuInteraction,
} from 'discord.js';
import type { VerificationOverride } from '#models/verificationOverride.model';
import { listGuildOverrides } from '#services/verificationOverrides';
import { logger } from '#util/logger';
import { catchUnknownMessage } from '#util/message';
import { overrideAccessError } from './verifyOverrideAccess';
import { handleViewOverride } from './verifyOverrideView';

const rowEmojis = ['🟪', '🟦', '🟨', '🟧', '🟩'];
const ITEMS_PER_PAGE = rowEmojis.length;

export async function handleListOverrides(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
    try {
        const overrides = await listGuildOverrides(guild.id);
        if (overrides.length === 0) {
            await interaction.editReply(
                'No server overrides yet. Use `/verifyoverride create` to adjust a member’s department or entrance year.'
            );
            return;
        }

        await showOverrides(interaction, guild, overrides);
    } catch (error) {
        logger.error(error, 'Error in handleListOverrides');

        await interaction
            .editReply({
                embeds: [
                    new EmbedBuilder()
                        .setColor('Red')
                        .setDescription('An error occurred while listing verification overrides. Please try again later.'),
                ],
            })
            .catch(catchUnknownMessage);
    }
}

async function showOverrides(interaction: ChatInputCommandInteraction, guild: Guild, overrides: VerificationOverride[]) {
    const totalPages = Math.ceil(overrides.length / ITEMS_PER_PAGE);
    let page = 0;
    const render = () => listPage(guild, overrides, page, totalPages);
    const message = await interaction.editReply(render());
    const collector = message.createMessageComponentCollector({
        time: 1000 * 60 * 10, // 10 minutes
        filter: (i) => i.user.id === interaction.user.id,
    });

    collector.on('collect', async (i) => {
        try {
            const error = await overrideAccessError(i);
            if (error) {
                await i.update({ content: error, embeds: [], components: [] });
                collector.stop();
                return;
            }
            if (i.isButton()) {
                const step = i.customId === 'verifyoverrideListPrev' ? -1 : 1;
                page = (page + step + totalPages) % totalPages;
                await i.update(render());
            } else if (i.isStringSelectMenu() && i.customId === 'verifyoverrideListSelect') {
                await handleUserSelection(i, guild);
            }
        } catch (error) {
            logger.error(error, 'Error handling list interaction');
            const embed = new EmbedBuilder()
                .setColor('Red')
                .setDescription('An error occurred while processing your request. Please try again.');
            if (i.deferred) await i.editReply({ embeds: [embed] }).catch(catchUnknownMessage);
            else await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral }).catch(catchUnknownMessage);
        }
    });

    collector.on('end', async () => {
        await interaction.editReply({ components: [] }).catch(catchUnknownMessage);
    });
}

function listPage(guild: Guild, overrides: VerificationOverride[], page: number, totalPages: number) {
    const start = page * ITEMS_PER_PAGE;
    const select = new StringSelectMenuBuilder()
        .setCustomId('verifyoverrideListSelect')
        .setPlaceholder('Choose a member to view or delete an override');
    let description = '';
    for (const [index, override] of overrides.slice(start, start + ITEMS_PER_PAGE).entries()) {
        const number = start + index + 1;
        const name = guild.members.cache.get(override.discordId)?.displayName || `User ${override.discordId}`;
        const department = override.department || 'Unchanged';
        const year = override.o365CreatedDate?.getUTCFullYear().toString() ?? 'Unchanged';
        description += `**${number}.** <@${override.discordId}>\n`;
        description += `> Department: ${inlineCode(department)} | Year: ${inlineCode(year)}\n`;
        description += `> Created: <t:${Math.floor(override.createdAt.getTime() / 1000)}:R> by <@${override.createdBy}>\n\n`;
        select.addOptions(
            new StringSelectMenuOptionBuilder()
                .setLabel(`${number}. ${name}`)
                .setValue(override.discordId)
                .setDescription(`${year} | ${department}`.slice(0, 100))
                .setEmoji(rowEmojis[index])
        );
    }

    const embed = new EmbedBuilder()
        .setColor('Blue')
        .setTitle(`Server overrides (${overrides.length} total)`)
        .setFooter({ text: `Page ${page + 1} of ${totalPages}` })
        .setDescription(description);
    const components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
    ];
    if (totalPages > 1) {
        components.push(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setCustomId('verifyoverrideListPrev').setLabel('Previous').setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('verifyoverrideListNext').setLabel('Next').setStyle(ButtonStyle.Secondary)
            )
        );
    }
    return { embeds: [embed], components };
}

async function handleUserSelection(interaction: StringSelectMenuInteraction, guild: Guild): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const selectedUserId = interaction.values[0];

    if (!selectedUserId) {
        await interaction.editReply({
            embeds: [new EmbedBuilder().setColor('Red').setDescription('No user was selected. Please try again.')],
        });
        return;
    }

    try {
        const targetUser = await interaction.client.users.fetch(selectedUserId);
        await handleViewOverride(interaction, targetUser, guild);
    } catch (error) {
        logger.error(error, 'Error fetching user for override view');
        await interaction
            .editReply({
                embeds: [
                    new EmbedBuilder()
                        .setColor('Red')
                        .setDescription('Could not fetch user information. The user may no longer exist or be accessible.'),
                ],
            })
            .catch(catchUnknownMessage);
    }
}
