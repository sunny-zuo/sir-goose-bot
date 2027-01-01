import Client from '#src/Client';
import type { Message, PartialMessage } from 'discord.js';
import ButtonRoleModel from '#models/buttonRole.model';

export class MessageDeleteEventHandler {
    readonly eventName = 'messageDelete';

    constructor(readonly client: Client) {}

    async execute(message: Message | PartialMessage): Promise<void> {
        if (!message.partial && (message.author !== this.client.user || message.components.length === 0)) return;

        await ButtonRoleModel.deleteOne({ messageId: message.id });
    }
}
