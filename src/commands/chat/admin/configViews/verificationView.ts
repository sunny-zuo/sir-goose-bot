import {
    MessageFlags,
    ActionRowBuilder,
    ButtonBuilder,
    MessageComponentInteraction,
    EmbedBuilder,
    ButtonStyle,
    ComponentType,
    bold,
} from 'discord.js';
import { GuildConfigCache } from '#util/guildConfigCache';
import { OverviewView } from './overviewView';
import { Emojis, VERIFICATION_ADMIN_PERMISSIONS, VERIFICATION_GUIDE_URL } from '#util/constants';
import GuildConfigModel from '#models/guildConfig.model';
import { prepareRules } from '#src/verification/roles';
import { describeProblem, roleManagementNotice, verificationRulesMessage } from '#util/roleMessages';
import { overridesAvailable } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideAccess';

export class VerificationView {
    static async render(interaction: MessageComponentInteraction, filter: (i: MessageComponentInteraction) => boolean): Promise<void> {
        const config = await GuildConfigCache.fetchConfig(interaction.guildId!);
        const rules = prepareRules(config.verificationRules);
        const state = config.enableVerification ? `${Emojis.GreenCheck} ${bold('enabled')}` : `${Emojis.RedCross} ${bold('disabled')}`;
        const summary = rules.success ? `Managed verification roles: ${rules.value.managed.size}.` : describeProblem(rules);
        const showOverrides = config.enableVerification && (await overridesAvailable(config.guildId).catch(() => false));
        const hint = showOverrides ? '\n\nUse `/verifyoverride` to change a member’s department or entrance year in this server.' : '';

        const embed = new EmbedBuilder()
            .setTitle('Verification Configuration')
            .setDescription(`Verification is ${state}.\n\n${summary}${hint}`)
            .setFooter({ text: roleManagementNotice })
            .setColor('Blue')
            .setTimestamp();

        const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setCustomId('configVerificationEnable')
                .setStyle(ButtonStyle.Success)
                .setLabel('Enable')
                .setDisabled(config.enableVerification),
            new ButtonBuilder()
                .setCustomId('configVerificationDisable')
                .setStyle(ButtonStyle.Danger)
                .setLabel('Disable')
                .setDisabled(!config.enableVerification),
            new ButtonBuilder().setCustomId('configVerificationViewRules').setStyle(ButtonStyle.Primary).setLabel('View Rules'),
            new ButtonBuilder().setCustomId('verifyRules').setStyle(ButtonStyle.Primary).setLabel('Update Rules')
        );

        const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Read the Verification Guide').setURL(VERIFICATION_GUIDE_URL),
            new ButtonBuilder().setCustomId('configVerificationBack').setStyle(ButtonStyle.Secondary).setLabel('Back')
        );

        await interaction.update({ embeds: [embed], components: [row1, row2] });

        const message = interaction.message;

        const buttonCollector = message.createMessageComponentCollector({
            filter,
            componentType: ComponentType.Button,
            time: 1000 * 60 * 5,
        });

        buttonCollector.on('collect', async (i) => {
            switch (i.customId) {
                case 'configVerificationEnable':
                case 'configVerificationDisable': {
                    if (!i.memberPermissions?.has(VERIFICATION_ADMIN_PERMISSIONS)) {
                        await i.reply({
                            content: 'You need Manage Server and Manage Roles to change verification.',
                            flags: MessageFlags.Ephemeral,
                        });
                        return;
                    }
                    // Only change the toggle. The rule editor may have saved newer rules since this view opened.
                    const current = await GuildConfigModel.findOneAndUpdate(
                        { guildId: config.guildId },
                        { $set: { enableVerification: i.customId === 'configVerificationEnable' } },
                        { returnDocument: 'after', upsert: true }
                    );
                    GuildConfigCache.updateCache(current);
                    buttonCollector.stop('completed');
                    await VerificationView.render(i, filter);
                    break;
                }
                case 'configVerificationViewRules': {
                    const refreshedConfig = await GuildConfigCache.fetchOrCreate(i.guildId!);
                    await i.reply({ ...verificationRulesMessage(refreshedConfig), flags: MessageFlags.Ephemeral });
                    break;
                }
                case 'configVerificationBack':
                    buttonCollector.stop('completed');
                    await OverviewView.render(i, filter);
                    break;
            }
        });

        buttonCollector.on('end', async (_, reason) => {
            if (reason !== 'completed') {
                await message.edit({ components: [] });
            }
        });
    }
}
