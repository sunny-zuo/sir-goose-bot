import { statfs } from 'node:fs/promises';
import { Status } from 'discord.js';
import { connection, ConnectionStates } from 'mongoose';
import type Client from '#src/Client';
import UserModel from '#models/user.model';
import { cachedSignInMode } from '#services/verificationSettings';
import { fileLogAvailable, logger } from '#util/logger';
import { gauge, registry } from './metrics';

const discordReady = gauge('discord_ready', 'Discord client and all shards ready.');
const mongoReady = gauge('mongodb_ready', 'MongoDB connection ready.');
const ping = gauge('discord_ping_seconds', 'Mean gateway latency.');
const memory = gauge('process_resident_memory_bytes', 'Resident memory used by the bot.');
const started = gauge('process_start_time_seconds', 'Bot process start time.');
const fileLog = gauge('log_file_available', 'Writing to the local log file.');
const disk = gauge('log_filesystem_available_bytes', 'Space available on the log filesystem.');
const mode = gauge('sign_in_config', 'Active sign-in configuration.', 'mode');
const servers = gauge('servers', 'Servers in the Discord cache.');
const channels = gauge('channels', 'Channels in the Discord cache.');
const memberships = gauge('memberships', 'Server memberships, including bots and repeat members.');
const largest = gauge('largest_server_members', 'Membership of the largest cached server.');
const sizes = gauge('servers_by_size', 'Servers in each membership range.', 'size');
const accounts = gauge('linked_accounts', 'Distinct verified Discord accounts, including members who have left.');
const countedAt = gauge('linked_accounts_timestamp_seconds', 'Time of last successful account count.');

accounts.remove({});
countedAt.remove({});
started.set(Math.floor(Date.now() / 1000 - process.uptime()));

export function readiness(client: Client) {
    const shards = client.ws.shards;
    return {
        discord: client.isReady() && shards.size > 0 && shards.every((shard) => shard.status === Status.Ready),
        mongo: connection.readyState === ConnectionStates.connected,
    };
}

function collectReach(client: Client) {
    const ranges = [
        { size: '1–49', max: 49, count: 0 },
        { size: '50–199', max: 199, count: 0 },
        { size: '200–499', max: 499, count: 0 },
        { size: '500–999', max: 999, count: 0 },
        { size: '1000+', max: Infinity, count: 0 },
    ];
    let total = 0;
    let largestServer = 0;
    for (const guild of client.guilds.cache.values()) {
        const n = guild.memberCount;
        if (!n) continue;
        total += n;
        largestServer = Math.max(largestServer, n);
        ranges.find(({ max }) => n <= max)!.count++;
    }
    for (const { size, count } of ranges) sizes.set({ size }, count);
    servers.set(client.guilds.cache.size);
    channels.set(client.channels.cache.size);
    memberships.set(total);
    largest.set(largestServer);
}

// Reading a scrape never triggers Discord or MongoDB requests.
export async function renderMetrics(client: Client) {
    const space = await statfs('./logs').catch(() => null);
    if (space) disk.set(space.bavail * space.bsize);
    else disk.remove({});
    fileLog.set(Number(fileLogAvailable()));
    const { discord, mongo } = readiness(client);
    discordReady.set(Number(discord));
    mongoReady.set(Number(mongo));
    const latency = client.ws.ping;
    if (Number.isFinite(latency) && latency >= 0) ping.set(latency / 1000);
    else ping.remove({});
    memory.set(process.memoryUsage.rss());
    mode.reset();
    mode.set({ mode: cachedSignInMode() }, 1);
    collectReach(client);
    return registry.metrics();
}

// One bounded background read per day. Count on the server so no identities
// leave MongoDB. Keep the last successful snapshot if a later refresh fails.
export async function refreshLinkedAccounts() {
    try {
        const [result] = await UserModel.aggregate<{ count: number }>([
            { $match: { verified: true } },
            { $group: { _id: '$discordId' } },
            { $count: 'count' },
        ]).option({ maxTimeMS: 2000, allowDiskUse: false });
        accounts.set(result?.count ?? 0);
        countedAt.setToCurrentTime();
    } catch {
        logger.warn('Could not refresh the daily linked account count');
    }
}

export function startAccountCounts() {
    void refreshLinkedAccounts();
    setInterval(() => void refreshLinkedAccounts(), 24 * 60 * 60 * 1000).unref();
}
