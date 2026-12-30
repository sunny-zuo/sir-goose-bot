import Client from '#src/Client';
import type { Message, PartialMessage } from 'discord.js';
import ButtonRoleModel from '#models/buttonRole.model';
import { logger } from '#util/logger';

export class MessageDeleteEventHandler {
    readonly eventName = 'messageDelete';

    constructor(readonly client: Client) {}

    async execute(message: Message | PartialMessage): Promise<void> {
        if (!message.partial && (message.author !== this.client.user || message.components.length === 0)) return;

        const deleteResult = await ButtonRoleModel.deleteOne({ messageId: message.id });
        if (deleteResult.acknowledged && deleteResult.deletedCount) {
            logger.info({ event: { name: this.eventName }, messageId: message.id }, `Deleted button role with message id ${message.id}.`);
        }
    }
}
