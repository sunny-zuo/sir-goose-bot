import { MessageFlags, ButtonInteraction } from 'discord.js';
import { ButtonInteractionHandler } from './buttonInteractionHandler';
import { sendVerificationReplies } from '#util/verification';
import { Cooldown } from '#util/cooldown';
import Client from '#src/Client';

export class RequestVerificationLink implements ButtonInteractionHandler {
    readonly client: Client;
    readonly customId = 'requestVerificationLink';
    readonly cooldown: Cooldown;
    readonly limitMessage = 'Check your DMs for the most recent verification link. If you need a new one, try again in a few minutes.';

    constructor(client: Client) {
        this.client = client;
        this.cooldown = new Cooldown(600, 5);
    }

    async execute(interaction: ButtonInteraction): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await sendVerificationReplies(this.client, interaction);
    }
}
