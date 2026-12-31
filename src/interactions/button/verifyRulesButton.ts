import { canManageVerification } from '#util/verificationAccess';
import { ButtonInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { ruleImportModal } from '../ruleImport/input';
import { reviewRuleImport } from '../ruleImport/review';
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

    async execute(interaction: ButtonInteraction, action?: string): Promise<void> {
        if (action === 'restore') return reviewRuleImport(interaction);
        if (!canManageVerification(interaction)) {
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

        await interaction.showModal(ruleImportModal());
    }
}
