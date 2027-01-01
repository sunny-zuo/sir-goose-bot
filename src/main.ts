import { once } from 'node:events';
import mongoose from 'mongoose';
import { Events, GatewayIntentBits, Partials } from 'discord.js';
import Client from './Client';
import { startWebApp } from './web/app';
import UserModel from '#models/user.model';
import { loadCustomImports } from './services/customImports';
import { logger } from '#util/logger';
import { startAccountCounts } from './observability/runtime';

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

let stage = 'MongoDB';
async function init(): Promise<void> {
    mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
    mongoose.connection.on('connected', () => logger.info('MongoDB connected'));
    client.on(Events.ShardDisconnect, () => logger.warn('Discord disconnected'));
    client.on(Events.ShardReconnecting, () => logger.warn('Discord reconnecting'));
    client.on(Events.ShardResume, () => logger.info('Discord session resumed'));

    if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
    await mongoose.connect(process.env.MONGO_URI);
    await UserModel.init();

    stage = 'roster imports';
    loadCustomImports();

    // Keep the listener on the startup path so a bind error reaches the fatal error handler.
    stage = 'Discord';
    await Promise.all([once(client, Events.ClientReady), client.login(process.env.DISCORD_TOKEN)]);
    stage = 'web listener';
    await startWebApp(client, { port: Number(process.env.PORT || 5000) });
    if (process.env.METRICS_BEARER_TOKEN?.trim()) startAccountCounts();
}

function exit(code: number) {
    // Give the final log entry time to drain, even if initialization failed.
    setTimeout(() => process.exit(code), 500).unref();
    logger.flush(() => process.exit(code));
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
        logger.warn({ err: e }, 'Shutdown did not finish cleanly');
    }

    exit(0);
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

init().catch((error) => {
    logger.error({ err: error, stage }, 'Could not start Sir Goose');
    exit(1);
});
