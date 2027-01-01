import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { Gauge } from '@prometheus-io/client';
import { Collection, Status } from 'discord.js';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import AdminConfigModel from '#models/adminConfig.model';
import UserModel from '#models/user.model';
import { VERIFICATION_APP_KEY } from '#services/verificationSettings';
import { AdminConfigCache } from '#util/adminConfigCache';
import { startWebApp } from '#src/web/app';
import { registry, recordSignIn, startBulkRun } from './metrics';
import { refreshLinkedAccounts } from './runtime';

jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() }, fileLogAvailable: () => true }));

const originalEnv = process.env;
const token = 'metrics-test-secret';
const bearer = 'Bearer ' + token;
let mongo: MongoMemoryServer;

beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await connect(mongo.getUri());
    await UserModel.init();
}, 60000);

beforeEach(() => {
    process.env = { ...originalEnv, CLIENT_ID: 'demo', CLIENT_SECRET: 'app-secret', TENANT_ID: 'demo', SERVER_URI: 'https://example.com' };
    delete process.env.FALLBACK_CLIENT_ID;
    AdminConfigCache._resetCacheForTesting();
});

afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
});

afterAll(async () => {
    await connection.close();
    await mongo?.stop();
});

async function web(secret = token) {
    process.env.METRICS_BEARER_TOKEN = secret;
    const ws = { ping: 23, shards: new Collection([[0, { status: Status.Ready }]]) };
    const ready = jest.fn(() => true);
    const servers = [1, 49, 50, 199, 200, 499, 500, 999, 1000, 1234].map((memberCount) => ({ name: 'Private club', memberCount }));
    const client = {
        isReady: ready,
        ws,
        guilds: { cache: new Map(servers.map((server, index) => [index, server])) },
        channels: { cache: { size: 42 } },
    } as unknown as Client;
    const server = await startWebApp(client, { host: '127.0.0.1', port: 0 });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
        ws,
        ready,
        get: (path: string, authorization?: string) => fetch(origin + path, { headers: authorization ? { authorization } : {} }),
        [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
    };
}

it('keeps liveness separate from local readiness through shard and database disconnects', async () => {
    await using app = await web();
    async function check(discord: number, mongo: number) {
        const response = await app.get('/health');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.status).toBe(discord && mongo ? 200 : 503);
        expect(await response.text()).toBe(discord && mongo ? 'ok' : '');
        const metrics = await (await app.get('/metrics', bearer)).text();
        expect(metrics).toContain('sir_goose_discord_ready ' + discord);
        expect(metrics).toContain('sir_goose_mongodb_ready ' + mongo);
    }
    await check(1, 1);
    app.ws.shards.set(1, { status: Status.Reconnecting });
    await check(0, 1);
    app.ws.shards.clear();
    await check(0, 1);
    app.ws.shards.set(0, { status: Status.Ready });
    app.ready.mockReturnValue(false);
    await check(0, 1);
    app.ready.mockReturnValue(true);
    await connection.close();
    try {
        await check(1, 0);
        expect((await app.get('/')).status).toBe(200);
    } finally {
        await connect(mongo.getUri());
    }
    await check(1, 1);
});

it('disables the exporter with a blank secret, independently of health', async () => {
    await using app = await web('   ');
    const response = await app.get('/metrics', bearer);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await app.get('/health')).status).toBe(200);
});

it('rejects bad credentials before collecting and contains exporter failures', async () => {
    await using app = await web();
    const collect = jest.spyOn(registry, 'metrics').mockRejectedValueOnce(new Error('private diagnostic'));
    for (const header of [undefined, token, bearer + '!', bearer.slice(0, -1) + 'X', 'Basic ' + token]) {
        const response = await app.get('/metrics?token=' + token, header);
        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.text()).toBe('');
    }
    expect(collect).not.toHaveBeenCalled();
    const failure = await app.get('/metrics', bearer);
    expect(failure.status).toBe(503);
    expect(failure.headers.get('cache-control')).toBe('no-store');
    expect(await failure.text()).toBe('');
    expect((await app.get('/health')).status).toBe(200);
    expect((await app.get('/metrics', bearer)).status).toBe(200);
});

it('uses fixed size groups and reads only cache state, even with invalid sign-in settings', async () => {
    await using app = await web();
    const lookup = jest.spyOn(AdminConfigModel, 'findOne');
    const count = jest.spyOn(UserModel, 'aggregate');
    const scrape = async () => (await app.get('/metrics', bearer)).text();
    const initial = await scrape();
    expect(initial).toContain('sir_goose_sign_in_config{mode="unknown"} 1');
    expect(initial).toContain('sir_goose_servers 10');
    expect(initial).toContain('sir_goose_channels 42');
    expect(initial).toContain('sir_goose_memberships 4731');
    expect(initial).toContain('sir_goose_largest_server_members 1234');
    expect(initial.match(/^sir_goose_servers_by_size.+ 2$/gm)).toHaveLength(5);
    expect(initial).toContain('sir_goose_discord_ping_seconds 0.023');
    AdminConfigCache.updateCache({ configs: new Map() });
    expect(await scrape()).toContain('sir_goose_sign_in_config{mode="primary"} 1');
    app.ws.ping = -1;
    for (const value of ['fallback', 'private-mode']) {
        AdminConfigCache.updateCache({ configs: new Map([[VERIFICATION_APP_KEY, { value, updatedAt: new Date() }]]) });
        const metrics = await scrape();
        expect(metrics).toContain('sir_goose_sign_in_config{mode="invalid"} 1');
        expect(metrics).not.toMatch(/private-mode|mode="primary"|^sir_goose_discord_ping_seconds /m);
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
});

it('counts distinct linked Discord accounts once, then serves the last good snapshot without touching MongoDB', async () => {
    await using app = await web();
    const scrape = async () => (await app.get('/metrics', bearer)).text();
    expect(await scrape()).not.toMatch(/^sir_goose_linked_accounts/m);
    await UserModel.create([
        { discordId: 'alice', verified: true },
        { discordId: 'alice', verified: true },
        { discordId: 'bob', verified: true },
        { discordId: 'pending', verified: false },
    ]);
    const aggregate = jest.spyOn(UserModel, 'aggregate');
    await refreshLinkedAccounts();
    expect(aggregate.mock.results[0].value.options).toMatchObject({ maxTimeMS: 2000, allowDiskUse: false });
    const snapshot = (body: string) => body.match(/^sir_goose_linked_accounts.*$/gm);
    const first = snapshot(await scrape());
    expect(first).toEqual(['sir_goose_linked_accounts 2', expect.stringMatching(/^sir_goose_linked_accounts_timestamp_seconds [1-9]/)]);
    expect(snapshot(await scrape())).toEqual(first);
    expect(aggregate).toHaveBeenCalledTimes(1);
    aggregate.mockImplementationOnce(() => {
        throw new Error('busy');
    });
    await refreshLinkedAccounts();
    expect(snapshot(await scrape())).toEqual(first);
});

it('keeps the full export bounded and excludes the global registry, server names, identities and credentials', async () => {
    await using app = await web();
    await refreshLinkedAccounts();
    // CI has no bind mount. Exercise the full export with an available filesystem.
    const space = await fs.statfs('.');
    const disk = jest.spyOn(fs, 'statfs').mockResolvedValue(space);
    const unrelated = new Gauge({ name: 'third_party', help: 'Unrelated metric.' });
    unrelated.set(42);
    for (const result of ['provider_error', 'cancelled', 'interrupted', 'configuration'] as const) recordSignIn('unknown', result, false);
    for (const action of ['preview', 'sync', 'retry'] as const) startBulkRun(action)('complete');
    const response = await app.get('/metrics', bearer);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toContain('text/plain');
    const body = await response.text();
    expect(body).not.toMatch(/third_party|Private club|alice|metrics-test-secret|app-secret|example.com/);
    const samples = body.split('\n').filter((line) => line && !line.startsWith('#'));
    expect(samples.every((line) => line.startsWith('sir_goose_'))).toBe(true);
    expect(samples.length).toBeLessThanOrEqual(120);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(16 * 1024);

    const exported = new Set(samples.map((sample) => sample.split(/[ {]/, 1)[0]));
    const dashboard = readFileSync('docs/sir-goose-dashboard.json', 'utf8');
    const guide = readFileSync('docs/observability.md', 'utf8');
    const referenced = new Set((dashboard + guide).match(/sir_goose_\w+/g));
    expect([...exported]).toEqual(expect.arrayContaining([...referenced]));

    disk.mockRejectedValueOnce(new Error('no log mount'));
    const withoutDisk = await app.get('/metrics', bearer);
    expect(withoutDisk.status).toBe(200);
    expect(await withoutDisk.text()).not.toMatch(/^sir_goose_log_filesystem_available_bytes /m);
});
