import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import {
    ButtonInteraction,
    ActionRowBuilder,
    EmbedBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ModalActionRowComponentBuilder,
} from 'discord.js';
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
                embeds: [
                    new EmbedBuilder()
                        .setDescription('You need Manage Server and Manage Roles to update verification rules.')
                        .setColor('Red'),
                ],
            });
            return;
        }

        const modal = new ModalBuilder().setCustomId('verifyRulesModal').setTitle('Verification Rules');

        const ruleStringInput = new TextInputBuilder()
            .setCustomId('ruleStringInput')
            .setLabel('Paste ruleset here:')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

        const actionRow = new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(ruleStringInput);

        modal.addComponents(actionRow);

        await interaction.showModal(modal);
    }
}
