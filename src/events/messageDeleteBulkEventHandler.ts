import Client from '#src/Client';
import type { ClientEvents } from 'discord.js';
import ButtonRoleModel from '#models/buttonRole.model';
import { logger } from '#util/logger';

export class MessageDeleteBulkEventHandler {
    readonly eventName = 'messageDeleteBulk';

    constructor(readonly client: Client) {}

    async execute(messages: ClientEvents['messageDeleteBulk'][0]): Promise<void> {
        const messageIds = [];
        for (const message of messages.values()) {
            if (!message.partial && (message.author !== this.client.user || message.components.length === 0)) continue;
            messageIds.push(message.id);
        }
        if (!messageIds.length) return;

        const deleteResult = await ButtonRoleModel.deleteMany({ messageId: { $in: messageIds } });
        if (deleteResult.acknowledged && deleteResult.deletedCount) {
            logger.info(
                { event: { name: this.eventName }, messageIds },
                `Deleted ${deleteResult.deletedCount} button role documents from bulk message delete.`
            );
        }
    }
}
