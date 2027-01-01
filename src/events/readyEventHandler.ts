import Client from '#src/Client';
import { cachedSignInMode } from '#services/verificationSettings';
import { AdminConfigCache } from '#util/adminConfigCache';
import { logger } from '#util/logger';
import { ActivityType, Events } from 'discord.js';
import { GuildConfigCache } from '#util/guildConfigCache';

export class ReadyEventHandler {
    readonly eventName = Events.ClientReady;

    constructor(readonly client: Client) {}

    async execute(): Promise<void> {
        const client = this.client;
        logger.info('Discord client ready');

        client.user!.setActivity('for /help', { type: ActivityType.Watching });

        // check if admin commands are deployed in the specified ADMIN_GUILD_ID and deploy them
        // if not; this prevents being stuck in a scenario where there is no way to deploy commands
        if (process.env.ADMIN_GUILD_ID) {
            const adminGuild = client.guilds.cache.get(process.env.ADMIN_GUILD_ID);
            if (adminGuild) {
                const existingCommands = await adminGuild.commands.fetch();

                if (!existingCommands.map((c) => c.name).includes('deploy')) {
                    await client.deployOwnerOnlyCommands(adminGuild);
                }
            } else {
                logger.warn('Admin server not found');
            }
        }

        Promise.all([AdminConfigCache.reloadCache(), GuildConfigCache.reloadCache()])
            .then(() => {
                const mode = cachedSignInMode();
                if (mode === 'invalid') logger.warn('Verification sign-in is misconfigured. Check /adminconfig view.');
                else logger.info({ mode }, 'Loaded sign-in settings');
            })
            .catch((err) => logger.error({ err }, 'Error loading admin and guild settings'));
    }
}
