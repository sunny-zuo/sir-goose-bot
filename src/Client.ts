import Discord, {
    ApplicationCommandData,
    ApplicationCommandOptionData,
    ApplicationCommandType,
    ClientOptions,
    Collection,
    Guild,
    User,
} from 'discord.js';
import { ChatCommand } from './commands/chat/ChatCommand';
import { MessageContextMenuCommand } from './commands/contextMenu/message/MessageContextMenuCommand';
import { UserContextMenuCommand } from './commands/contextMenu/user/UserContextMenuCommand';
import { registerEvents } from './events';
import ChatCommands from './commands/chat';
import MessageContextMenuCommands from './commands/contextMenu/message';
import UserContextMenuCommands from './commands/contextMenu/user';
import { logger } from '#util/logger';
import { WebApp } from './web/app';

export default class Client extends Discord.Client {
    chatCommands: Collection<string, ChatCommand>;
    messageContextMenuCommands: Collection<string, MessageContextMenuCommand>;
    userContextMenuCommands: Collection<string, UserContextMenuCommand>;
    webApp: WebApp;

    constructor(options: ClientOptions) {
        super(options);

        this.webApp = new WebApp(this);

        this.chatCommands = new Collection<string, ChatCommand>();
        this.messageContextMenuCommands = new Collection<string, MessageContextMenuCommand>();
        this.userContextMenuCommands = new Collection<string, UserContextMenuCommand>();

        registerEvents(this);
        this.loadCommands();
    }

    loadCommands(): void {
        for (const ChatCommand of ChatCommands) {
            try {
                const command = new ChatCommand(this);
                logger.info({ event: { name: command.name } }, `Registering chat command: ${command.name}`);

                this.chatCommands.set(command.name, command);
            } catch (e) {
                logger.error(e, e.message);
            }
        }

        for (const MessageContextMenuCommand of MessageContextMenuCommands) {
            try {
                const command = new MessageContextMenuCommand(this);
                logger.info({ event: { name: command.name } }, `Registering message context menu command: ${command.name}`);

                this.messageContextMenuCommands.set(command.name, command);
            } catch (e) {
                logger.error(e, e.message);
            }
        }

        for (const UserContextMenuCommand of UserContextMenuCommands) {
            try {
                const command = new UserContextMenuCommand(this);
                logger.info({ event: { name: command.name } }, `Registering user context menu command: ${command.name}`);

                this.userContextMenuCommands.set(command.name, command);
            } catch (e) {
                logger.error(e, e.message);
            }
        }
    }

    isOwner(user: User): boolean {
        return user.id === process.env.OWNER_ID;
    }

    async deployOwnerOnlyCommands(guild: Guild) {
        const data: ApplicationCommandData[] = [];

        for (const [, command] of this.chatCommands) {
            if (command.isSlashCommand && command.ownerOnly) {
                data.push({
                    name: command.name,
                    description: command.description,
                    options: command.options as ApplicationCommandOptionData[],
                    type: ApplicationCommandType.ChatInput,
                });
            }
        }

        await guild.commands.set(data);
        logger.info(`Deployed owner-only commands in admin guild ${guild.name}`);
    }
}
