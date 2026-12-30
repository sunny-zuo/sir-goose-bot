import Client from '#src/Client';
import { logger } from '#util/logger';
import { AuditLogEvent, Guild } from 'discord.js';

export class GuildCreateEventHandler {
    readonly eventName = 'guildCreate';

    constructor(readonly client: Client) {}

    async execute(guild: Guild): Promise<void> {
        let botInviter;

        try {
            const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 1 });
            const log = logs.entries.first();

            if (log && log.target && log.target.id === this.client.user?.id) {
                botInviter = log.executor;
            }
        } catch {}

        logger.info({
            event: { name: this.eventName, guild: { id: guild.id, name: guild.name }, user: { id: botInviter?.id ?? 'unknown' } },
        });
    }
}
