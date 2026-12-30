import { once } from 'node:events';
import mongoose from 'mongoose';
import { Events, GatewayIntentBits, Partials } from 'discord.js';
import Client from './Client';
import { startMetricsServer, startWebApp } from './web/app';
import { verificationSettings } from './services/verificationSettings';
import UserModel from '#models/user.model';
import { loadCustomImports } from './services/customImports';
import { logger } from '#util/logger';
import { register, collectDefaultMetrics } from '@prometheus-io/client';

mongoose.set('strictQuery', false);

const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
];
const partials: Partials[] = [Partials.Channel, Partials.Message];
const client = new Client({ intents: intents, partials: partials });

const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 8000);

async function init(): Promise<void> {
    register.setDefaultLabels({ app: 'sir-goose-bot' });
    collectDefaultMetrics({ register, prefix: 'sir_goose_bot_' });

    if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
    await mongoose.connect(process.env.MONGO_URI);
    await UserModel.init();
    logger.info('Successfully connected to MongoDB database');

    loadCustomImports();
    if (!verificationSettings()) {
        logger.warn('Cannot issue new verification links. Check SERVER_URI, TENANT_ID, CLIENT_ID and CLIENT_SECRET.');
    }

    // Keep the listener on the startup path so a bind error reaches the fatal error handler.
    await Promise.all([once(client, Events.ClientReady), client.login(process.env.DISCORD_TOKEN)]);
    await startWebApp(client, { port: Number(process.env.PORT || 5000) });
    startMetricsServer();
}

let isShuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
    if (isShuttingDown) return;
    isShuttingDown = true;

    logger.info({ signal }, 'Shutting down');

    const cleanup = Promise.all([client.destroy(), mongoose.disconnect()]);
    const timeout = new Promise<never>((_, reject) => {
        const timeoutId = setTimeout(() => reject(new Error('Timed out waiting for connections to close')), SHUTDOWN_TIMEOUT_MS);
        timeoutId.unref();
    });

    try {
        await Promise.race([cleanup, timeout]);
    } catch (e) {
        logger.warn(e, 'Shutdown did not finish cleanly');
    }

    process.exit(0);
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

init().catch((error) => {
    logger.error(error, 'Error initializing application.');
    process.exit(1);
});
