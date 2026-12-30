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
import { handleViewOverride } from './verifyOverrideView';

const rowEmojis = ['🟪', '🟦', '🟨', '🟧', '🟩'];
const ITEMS_PER_PAGE = rowEmojis.length;

export async function handleListOverrides(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
    try {
        const overrides = await listGuildOverrides(guild.id);
        if (overrides.length === 0) {
            const embed = new EmbedBuilder().setColor('Yellow').setTitle('No Verification Overrides Found')
                .setDescription(`This server has no active verification overrides. Verification overrides are a feature that allows you to manually set the department and/or entrance year of user(s) for verification purposes. This can be used to fix data inaccuracies or to manually verify a user in this server.

                Use ${inlineCode('/verifyoverride create')} to create your first override.`);

            await interaction.editReply({ embeds: [embed] });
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
    const render = () => listPage(overrides, page, totalPages);
    const message = await interaction.editReply(render());
    const collector = message.createMessageComponentCollector({
        time: 1000 * 60 * 10, // 10 minutes
        filter: (i) => i.user.id === interaction.user.id,
    });

    collector.on('collect', async (i) => {
        try {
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

function listPage(overrides: VerificationOverride[], page: number, totalPages: number) {
    const start = page * ITEMS_PER_PAGE;
    const select = new StringSelectMenuBuilder()
        .setCustomId('verifyoverrideListSelect')
        .setPlaceholder('Select a user to view their override details');
    let description = '';
    for (const [index, override] of overrides.slice(start, start + ITEMS_PER_PAGE).entries()) {
        const number = start + index + 1;
        const department = override.department || '<not overridden>';
        const year = override.o365CreatedDate?.getUTCFullYear().toString() ?? '<not overridden>';
        description += `**${number}.** <@${override.discordId}> (Discord ID: ${override.discordId})\n`;
        description += `> Department: ${inlineCode(department)} | Year: ${inlineCode(year)}\n`;
        description += `> Created: <t:${Math.floor(override.createdAt.getTime() / 1000)}:R> by <@${override.createdBy}>\n\n`;
        select.addOptions(
            new StringSelectMenuOptionBuilder()
                .setLabel(`${number}. User ${override.discordId}`)
                .setValue(override.discordId)
                .setDescription(`${year} | ${department}`.slice(0, 100))
                .setEmoji(rowEmojis[index])
        );
    }

    const embed = new EmbedBuilder()
        .setColor('Blue')
        .setTitle(`Verification Overrides (${overrides.length} total)`)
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
