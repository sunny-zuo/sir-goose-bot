import type { ClientEvents } from 'discord.js';
import type Client from '#src/Client';
import { logger } from '#util/logger';
import { ButtonInteractionCreateEventHandler } from './buttonInteractionCreateEventHandler';
import { ChatInputCommandInteractionCreateEventHandler } from './chatInputCommandInteractionCreateEventHandler';
import { MessageContextMenuCommandInteractionCreateEventHandler } from './messageContextMenuInteractionCreateEventHandler';
import { UserContextMenuCommandInteractionCreateEventHandler } from './userContextMenuCommandInteractionCreateEventHandler';
import { GuildCreateEventHandler } from './guildCreateEventHandler';
import { GuildDeleteEventHandler } from './guildDeleteEventHandler';
import { GuildMemberAddEventHandler } from './guildMemberAddEventHandler';
import { MessageCreateEventHandler } from './messageCreateEventHandler';
import { MessageDeleteBulkEventHandler } from './messageDeleteBulkEventHandler';
import { MessageDeleteEventHandler } from './messageDeleteEventHandler';
import { ReadyEventHandler } from './readyEventHandler';
import { SelectMenuInteractionCreateEventHandler } from './selectMenuInteractionCreateEventHandler';
import { RoleCreateEventHandler } from './roleCreateEventHandler';
import { RoleDeleteEventHandler } from './roleDeleteEventHandler';
import { RoleUpdateEventHandler } from './roleUpdateEventHandler';
import { ModalSubmitInteractionCreateEventHandler } from './modalSubmitInteractionCreateEventHandler';

type EventHandler<Name extends keyof ClientEvents> = {
    readonly eventName: Name;
    execute: (...args: ClientEvents[Name]) => Promise<void>;
};

export function registerEvents(client: Client): void {
    function register<Name extends keyof ClientEvents>(Handler: new (client: Client) => EventHandler<Name>) {
        try {
            const handler = new Handler(client);
            const { eventName } = handler;
            logger.info({ event: { name: eventName } }, `Registering event: ${eventName}`);

            client.on(eventName, async (...args) => {
                try {
                    await handler.execute(...args);
                } catch (error) {
                    logger.error(error, `Error from event handler for event "${eventName}"`);
                }
            });
        } catch (error) {
            logger.error(error, `Could not register ${Handler.name}`);
        }
    }

    register(GuildMemberAddEventHandler);
    register(ButtonInteractionCreateEventHandler);
    register(ChatInputCommandInteractionCreateEventHandler);
    register(MessageContextMenuCommandInteractionCreateEventHandler);
    register(UserContextMenuCommandInteractionCreateEventHandler);
    register(GuildCreateEventHandler);
    register(GuildDeleteEventHandler);
    register(MessageCreateEventHandler);
    register(MessageDeleteBulkEventHandler);
    register(MessageDeleteEventHandler);
    register(ReadyEventHandler);
    register(SelectMenuInteractionCreateEventHandler);
    register(RoleCreateEventHandler);
    register(RoleDeleteEventHandler);
    register(RoleUpdateEventHandler);
    register(ModalSubmitInteractionCreateEventHandler);
}
