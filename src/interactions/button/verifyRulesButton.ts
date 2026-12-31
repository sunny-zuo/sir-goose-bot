import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { ButtonInteraction, LabelBuilder, EmbedBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { ButtonInteractionHandler } from './buttonInteractionHandler';
import { Cooldown } from '#util/cooldown';
import Client from '#src/Client';

export class VerifyRulesButton implements ButtonInteractionHandler {
    readonly client: Client;
    readonly customId = 'verifyRules';
    readonly cooldown: Cooldown;

    constructor(client: Client) {
        this.client = client;
        this.cooldown = new Cooldown(5, 3);
    }

    async execute(interaction: ButtonInteraction): Promise<void> {
        if (!interaction.inCachedGuild()) return;
        const member = interaction.member;

        if (!member.permissions.has(VERIFICATION_ADMIN_PERMISSIONS)) {
            await interaction.reply({
                flags: MessageFlags.Ephemeral,
                embeds: [
                    new EmbedBuilder()
                        .setDescription('You need Manage Server and Manage Roles to update verification rules.')
                        .setColor('Red'),
                ],
            });
            return;
        }

        const modal = new ModalBuilder().setCustomId('verifyRulesModal').setTitle('Verification Rules');

        const ruleStringInput = new TextInputBuilder().setCustomId('ruleStringInput').setStyle(TextInputStyle.Paragraph).setRequired(true);

        modal.addLabelComponents(
            new LabelBuilder()
                .setLabel('Paste rules from the rule builder')
                .setDescription('This replaces all rules. Leaving out unverified roles clears them.')
                .setTextInputComponent(ruleStringInput)
        );

        await interaction.showModal(modal);
    }
}
