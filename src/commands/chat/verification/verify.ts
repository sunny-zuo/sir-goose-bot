import type { ChatInputCommandInteraction } from 'discord.js';
import Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import { sendVerificationReplies } from '#util/verification';

export class Verify extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verify',
            description: 'Verify your UW identity to receive roles',
            category: 'Verification',
            isTextCommand: false,
            cooldownSeconds: 600,
            cooldownMaxUses: 5,
        });
    }

    execute(interaction: ChatInputCommandInteraction): Promise<void> {
        return sendVerificationReplies(this.client, interaction);
    }
}
