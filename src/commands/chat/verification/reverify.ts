import type { ChatInputCommandInteraction } from 'discord.js';
import Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import { sendVerificationReplies } from '#util/verification';

export class ReVerify extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'reverify',
            description: 'Reverify your UW identity to update your roles',
            category: 'Verification',
            cooldownSeconds: 600,
            cooldownMaxUses: 5,
            isTextCommand: false,
        });
    }

    execute(interaction: ChatInputCommandInteraction): Promise<void> {
        return sendVerificationReplies(this.client, interaction, 'reverify');
    }
}
