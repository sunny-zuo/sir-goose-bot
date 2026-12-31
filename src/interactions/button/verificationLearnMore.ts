import { MessageFlags, ButtonInteraction, EmbedBuilder } from 'discord.js';
import { ButtonInteractionHandler } from './buttonInteractionHandler';
import { Cooldown } from '#util/cooldown';
import { PRIVACY_POLICY_URL } from '#util/constants';
import Client from '#src/Client';

export class VerificationLearnMore implements ButtonInteractionHandler {
    readonly client: Client;
    readonly customId = 'verificationLearnMore';
    readonly cooldown: Cooldown;

    constructor(client: Client) {
        this.client = client;
        this.cooldown = new Cooldown(60, 3);
    }

    async execute(interaction: ButtonInteraction): Promise<void> {
        const embed = new EmbedBuilder()
            .setTitle('How verification works')
            .setColor('Blue')
            .addFields(
                {
                    name: 'How do I verify?',
                    value: 'Use the server’s verification button or run `/verify`. Select **Verify** in your direct messages or private reply. Sign in to Microsoft with your Waterloo account. Sir Goose never sees your password.',
                },
                {
                    name: 'What happens after sign-in?',
                    value: 'Sir Goose links your Waterloo profile to Discord and checks your roles in each server that uses verification. Each server sets its own rules. Some servers also use your name as your nickname.',
                },
                {
                    name: 'What if I’m missing a role?',
                    value: 'Run `/verify` in that server to check again. Ask a server admin if you still need help or can’t use a Waterloo account. Use `/reverify` to refresh your Waterloo profile.',
                },
                {
                    name: 'How is my information used?',
                    value: `Sir Goose uses your Waterloo profile to assign roles, enforce bans and help investigate misconduct. [Read the privacy policy](${PRIVACY_POLICY_URL}) or [ask for help](https://discord.gg/KHByMmrrw2).`,
                }
            );

        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
}
