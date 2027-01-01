import Client from '#src/Client';
import { logger } from '#util/logger';
import { Guild } from 'discord.js';

export class GuildCreateEventHandler {
    readonly eventName = 'guildCreate';

    constructor(readonly client: Client) {}

    execute(guild: Guild): void {
        logger.info({ server: guild.name }, 'Joined server');
    }
}
