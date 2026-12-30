import type { ButtonInteraction } from 'discord.js';
import { ButtonInteractionHandler } from './buttonInteractionHandler';
import { sendVerificationReplies } from '#util/verification';
import { Cooldown } from '#util/cooldown';
import Client from '#src/Client';

export class RequestVerificationLink implements ButtonInteractionHandler {
    readonly client: Client;
    readonly customId = 'requestVerificationLink';
    readonly cooldown: Cooldown;
    readonly limitMessage = 'Use your most recent Verify button or try again in a few minutes.';

    constructor(client: Client) {
        this.client = client;
        this.cooldown = new Cooldown(600, 5);
    }

    execute(interaction: ButtonInteraction): Promise<void> {
        return sendVerificationReplies(this.client, interaction);
    }
}
