import { registry } from '#src/observability/metrics';
import { readMetric } from '#src/observability/__tests__/readMetric';
import { hash } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import UserModel from '#models/user.model';
import { assignAllRoles, type ServerRoleUpdate } from '#services/roleAssignmentService';
import { AdminConfigCache } from '#util/adminConfigCache';
import { VERIFICATION_APP_KEY } from '#services/verificationSettings';
import { issueVerificationLink } from '#services/verificationLinks';
import { startWebApp } from '../app';
import * as microsoft from '../microsoft';

jest.mock('#services/roleAssignmentService', () => ({ assignAllRoles: jest.fn() }));
const mockLogs: string[] = [];
jest.mock('#util/logger', () => {
    const { pino } = jest.requireActual<typeof import('pino')>('pino');
    return { logger: pino({}, { write: (line: string) => mockLogs.push(line) }) };
});

const originalEnv = process.env;
const discordId = '100000000000000001';
const old = {
    discordId,
    verified: true,
    department: 'SE',
    uwid: 'old',
    o365CreatedDate: new Date('2021-06-01'),
    givenName: 'Old',
    surname: 'Name',
    refreshToken: 'old-token',
    refreshTokenClientId: 'old-app',
};
const graph = { userPrincipalName: 'new@uwaterloo.ca', department: 'CS', createdDateTime: '2023-06-02T00:00:00Z' };
const success = 'You’re verified!';
const guildId = '200000000000000002';
const client = {} as Client;
const syncResult = { changed: 1, unchanged: 0, blocked: 0, failed: 0, skipped: 0, noMatch: 0, affectedServers: [] };
const sync = jest.mocked(assignAllRoles);
const request = globalThis.fetch;
let provider: jest.SpiedFunction<typeof fetch>;
let mongo: MongoMemoryServer;
let server: Server;
let origin: string;

beforeAll(async () => {
    process.env = { ...originalEnv, CLIENT_ID: 'test', CLIENT_SECRET: 'test-secret', TENANT_ID: 'test', SERVER_URI: 'https://example.com' };
    mongo = await MongoMemoryServer.create();
    await connect(mongo.getUri());
    await UserModel.init();
    server = await startWebApp(client, { port: 0, host: '127.0.0.1' });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60000);

afterAll(async () => {
    process.env = originalEnv;
    await server?.[Symbol.asyncDispose]();
    await connection.close();
    await mongo?.stop();
});

beforeEach(async () => {
    mockLogs.length = 0;
    registry.resetMetrics();
    sync.mockReset().mockImplementation((_client, _discordId, options) => {
        options!.onResult!(guildId, { name: 'CS Club', roles: ['Student'] });
        return Promise.resolve(syncResult);
    });
    provider = jest.spyOn(globalThis, 'fetch').mockImplementation((url) => {
        const data = String(url).endsWith('/token') ? { access_token: 'test-access-token' } : graph;
        return Promise.resolve(Response.json(data));
    });
    await UserModel.deleteMany({});
    await UserModel.create(old);
});

afterEach(() => jest.restoreAllMocks());

function visit(link: string, method = 'GET') {
    return request(origin + new URL(link).pathname, { redirect: 'manual', method });
}

async function begin(link?: string) {
    const url = link ?? (await issueVerificationLink(discordId));
    const redirect = await visit(url);
    expect(redirect.status).toBe(302);
    const location = new URL(redirect.headers.get('location')!);
    expect(redirect.headers.has('set-cookie')).toBe(false);
    expect(redirect.headers.get('cache-control')).toBe('no-store');
    expect(redirect.headers.get('referrer-policy')).toBe('no-referrer');
    const state = location.searchParams.get('state')!;
    return { url, location, state };
}

function callback({ state }: { state: string }, query = 'code=test-code', method = 'GET') {
    return request(`${origin}/authorize?${query}&state=${state}`, { redirect: 'manual', method });
}

async function receipt(response: Response) {
    expect(response.status).toBe(303);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const location = response.headers.get('location')!;
    expect(location).toMatch(/^\/verified#[\w-]{43}$/);
    await response.body?.cancel();
    return location.split('#')[1];
}

function status(key: string) {
    return request(origin + '/verified/status', { headers: { Authorization: `Bearer ${key}` } });
}

async function result(key: string) {
    const response = await status(key);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.has('set-cookie')).toBe(false);
    return response.json() as Promise<{ status: string; title: string; server?: string; servers: unknown[] }>;
}

async function complete(session: { state: string }, query?: string) {
    const response = await callback(session, query);
    expect(response.headers.has('set-cookie')).toBe(false);
    if (response.status !== 303) return response.text();
    return (await result(await receipt(response))).title;
}

function microsoftReturns(profile: object) {
    provider.mockResolvedValueOnce(Response.json({ access_token: 'test-access-token' })).mockResolvedValueOnce(Response.json(profile));
}

it('rejects startup if another server is already using the verification port', async () => {
    const { address, port } = server.address() as AddressInfo;
    await expect(startWebApp({} as Client, { host: address, port })).rejects.toMatchObject({ code: 'EADDRINUSE' });
});

it('uses a separate state and S256 PKCE challenge without cookies or logging credentials', async () => {
    const session = await begin();
    const linkToken = session.url.split('/').at(-1)!;
    expect(linkToken).toMatch(/^[\w-]{43}$/);
    expect(session.location.origin).toBe('https://login.microsoftonline.com');
    expect(session.location.searchParams.get('redirect_uri')).toBe('https://example.com/authorize');
    expect(session.location.href).not.toContain(linkToken);
    expect(session.state).toMatch(/^[\w-]{43}$/);
    expect(session.location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(session.location.href).not.toContain('test-secret');
    const stored = JSON.stringify(await UserModel.collection.findOne({ discordId }));
    expect(stored).not.toContain(linkToken);
    expect(stored).not.toContain(session.state);
    expect(await complete(session)).toBe(success);
    const [url, options] = provider.mock.calls[0];
    expect(url).toBe('https://login.microsoftonline.com/test/oauth2/v2.0/token');
    expect(options?.method).toBe('POST');
    const form = options?.body as URLSearchParams;
    expect(form.get('code')).toBe('test-code');
    const verifier = form.get('code_verifier')!;
    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(session.location.href).not.toContain(verifier);
    expect(session.location.searchParams.get('code_challenge')).toBe(hash('sha256', verifier, 'base64url'));
    expect(provider.mock.calls[1][1]?.headers).toEqual({ Authorization: 'Bearer test-access-token' });
    expect(mockLogs.length).toBeGreaterThan(0);
    for (const value of [linkToken, session.state, verifier, 'test-code', 'test-secret', 'test-access-token']) {
        expect(mockLogs.join('')).not.toContain(value);
    }
});

describe('switching Microsoft apps', () => {
    const ownerId = '200000000000000002';
    const setMode = (mode: string) => AdminConfigCache.setConfig(VERIFICATION_APP_KEY, mode);
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        env = process.env;
        process.env = { ...env, OWNER_ID: ownerId, FALLBACK_CLIENT_ID: 'backup', FALLBACK_CLIENT_SECRET: 'backup-secret' };
    });

    afterEach(() => {
        process.env = env;
        AdminConfigCache.updateCache({ configs: new Map() });
    });

    it('routes only the owner’s link to the backup in owner mode, including links already sent', async () => {
        const ownerLink = await issueVerificationLink(ownerId);
        const studentLink = await issueVerificationLink(discordId);
        await setMode('owner');
        await AdminConfigCache.reloadCache();
        const owner = await begin(ownerLink);
        expect(owner.location.searchParams.get('client_id')).toBe('backup');

        const forged = await request(origin + new URL(studentLink).pathname + `?discordId=${ownerId}&client_id=backup`, {
            redirect: 'manual',
        });
        expect(new URL(forged.headers.get('location')!).searchParams.get('client_id')).toBe('test');
        expect(await complete(owner)).toBe(success);
        expect(await UserModel.findOne({ discordId: ownerId }).lean()).toMatchObject({ verified: true, uwid: 'new' });
        expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    });

    it('can issue links, sign in and attribute the backup token without primary credentials', async () => {
        await setMode('fallback');
        delete process.env.CLIENT_ID;
        delete process.env.CLIENT_SECRET;
        const session = await begin();
        expect(session.location.pathname).toBe('/test/oauth2/v2.0/authorize');
        expect(session.location.searchParams.get('client_id')).toBe('backup');
        expect(session.location.searchParams.get('redirect_uri')).toBe('https://example.com/authorize');
        expect(session.location.searchParams.get('scope')).toBe('offline_access user.read');
        const pending = await UserModel.collection.findOne({ discordId });
        expect(JSON.stringify(pending) + session.location.href).not.toContain('backup-secret');
        provider.mockResolvedValueOnce(Response.json({ access_token: 'test-access-token', refresh_token: 'backup-token' }));
        expect(await complete(session)).toBe(success);
        expect(provider.mock.calls[0][0]).toBe('https://login.microsoftonline.com/test/oauth2/v2.0/token');
        const form = provider.mock.calls[0][1]?.body as URLSearchParams;
        expect(form.get('client_secret')).toBe('backup-secret');
        expect(form.get('client_id')).toBe('backup');
        expect(form.get('redirect_uri')).toBe('https://example.com/authorize');
        expect(hash('sha256', form.get('code_verifier')!, 'base64url')).toBe(session.location.searchParams.get('code_challenge'));
        expect(await UserModel.findOne({ discordId }).lean()).toMatchObject({
            refreshToken: 'backup-token',
            refreshTokenClientId: 'backup',
        });
        expect(mockLogs.join('')).not.toMatch(/backup-secret|backup-token/);
        expect(sync).toHaveBeenCalledTimes(1);
    });

    it.each(['primary', 'fallback'])('pins each tab to its own app when %s finishes after a switch', async (winner) => {
        const primary = await begin();
        await setMode('fallback');
        const fallback = await begin(primary.url);
        const useBackup = winner === 'fallback';
        if (useBackup) await setMode('primary');
        const winningId = useBackup ? 'backup' : 'test';
        const otherId = useBackup ? 'test' : 'backup';
        provider.mockResolvedValueOnce(Response.json({ access_token: 'test-access-token', refresh_token: 'winning-token' }));
        expect(await complete(useBackup ? fallback : primary, `code=test-code&client_id=${otherId}`)).toBe(success);
        const form = provider.mock.calls[0][1]?.body as URLSearchParams;
        expect(form.get('client_id')).toBe(winningId);
        expect(form.get('client_secret')).toBe(`${winningId}-secret`);
        expect(await UserModel.findOne({ discordId }).lean()).toMatchObject({
            refreshToken: 'winning-token',
            refreshTokenClientId: winningId,
        });
        expect(await complete(useBackup ? primary : fallback)).toContain('/verify');
        expect(provider).toHaveBeenCalledTimes(2);
        expect(sync).toHaveBeenCalledTimes(1);
        expect(await readMetric('sign_in_redirects_total', { issuer: 'primary' })).toBe(1);
        expect(await readMetric('sign_in_redirects_total', { issuer: 'fallback' })).toBe(1);
        expect(await readMetric('sign_in_callbacks_total', { issuer: winner })).toBe(1);
        expect(await readMetric('sign_in_results_total', { issuer: winner, result: 'linked' })).toBe(1);
        expect(await readMetric('profiles_saved_total', { kind: 'refresh' })).toBe(1);
        expect(await readMetric('verification_entry_total', { event: 'invalid_state' })).toBe(1);
    });

    it('recovers on the same link after the primary secret expires, without an automatic retry', async () => {
        const first = await begin();
        provider.mockResolvedValueOnce(Response.json({ error: 'invalid_client' }, { status: 401 }));
        expect(await complete(first)).toContain('temporarily unavailable');
        expect(provider).toHaveBeenCalledTimes(1);
        expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
        expect(sync).not.toHaveBeenCalled();

        await setMode('fallback');
        const retry = await begin(first.url);
        expect(retry.location.searchParams.get('client_id')).toBe('backup');
        expect(await complete(retry)).toBe(success);
        expect((provider.mock.calls[1][1]?.body as URLSearchParams).get('client_id')).toBe('backup');
        expect(sync).toHaveBeenCalledTimes(1);
        expect(await readMetric('sign_in_results_total', { issuer: 'primary', result: 'invalid_client' })).toBe(1);
        expect(await readMetric('last_invalid_client_timestamp_seconds', { issuer: 'primary' })).toBeGreaterThan(0);
        expect(await readMetric('last_linked_timestamp_seconds', { issuer: 'primary' })).toBe(0);
        expect(await readMetric('last_linked_timestamp_seconds', { issuer: 'fallback' })).toBeGreaterThan(0);
    });

    it('can observe redirects but no callbacks when a student stops at Microsoft', async () => {
        const first = await begin();
        await begin(first.url);
        expect(provider).not.toHaveBeenCalled();
        expect(sync).not.toHaveBeenCalled();
        expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
        await setMode('fallback');
        expect(await complete(await begin(first.url))).toBe(success);
        expect(await readMetric('verification_entry_total', { event: 'link_issued' })).toBe(1);
        expect(await readMetric('sign_in_redirects_total', { issuer: 'primary' })).toBe(2);
        expect(await readMetric('sign_in_callbacks_total', { issuer: 'primary' })).toBe(0);
        expect(await readMetric('sign_in_callbacks_total', { issuer: 'fallback' })).toBe(1);
        expect(sync).toHaveBeenCalledTimes(1);
    });

    it('finishes attempts from before deployment with the primary client', async () => {
        const session = await begin();
        await UserModel.collection.updateOne({ discordId }, { $unset: { 'verifyAttempts.0.clientId': 1 } });
        await setMode('fallback');
        expect(await complete(session)).toBe(success);
        expect((provider.mock.calls[0][1]?.body as URLSearchParams).get('client_id')).toBe('test');
    });

    it('never sends a code to a replacement client and lets the member reopen the link', async () => {
        await setMode('fallback');
        const session = await begin();
        process.env.FALLBACK_CLIENT_ID = 'replacement';
        expect((await callback(session)).status).toBe(503);
        expect(provider).not.toHaveBeenCalled();
        expect(sync).not.toHaveBeenCalled();
        expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
        await setMode('primary');
        expect(await complete(await begin(session.url))).toBe(success);
    });

    it('keeps other members on Waterloo if the configured owner trial loses its secret', async () => {
        const owner = await begin(await issueVerificationLink(ownerId));
        await setMode('owner');
        delete process.env.FALLBACK_CLIENT_SECRET;
        await expect(issueVerificationLink(ownerId)).rejects.toThrow();
        expect((await visit(owner.url)).status).toBe(503);
        expect((await begin()).location.searchParams.get('client_id')).toBe('test');
        expect(await complete(owner)).toBe(success);
    });
});

it.each(['https://example.com:8443', 'http://127.0.0.1:5000'])('uses one origin for links and callbacks at %s/', async (origin) => {
    const env = process.env;
    process.env = { ...env, SERVER_URI: `${origin}/` };
    try {
        const session = await begin();
        expect(session.url.startsWith(`${origin}/verify/`)).toBe(true);
        const callbackUrl = `${origin}/authorize`;
        expect(session.location.searchParams.get('redirect_uri')).toBe(callbackUrl);
        expect(await complete(session)).toBe(success);
        const form = provider.mock.calls[0][1]?.body as URLSearchParams;
        expect(form.get('redirect_uri')).toBe(callbackUrl);
    } finally {
        process.env = env;
    }
});

it.each([
    { CLIENT_ID: '' },
    { CLIENT_SECRET: '   ' },
    { TENANT_ID: '' },
    { TENANT_ID: 'common' },
    { TENANT_ID: 'Organizations' },
    { TENANT_ID: 'consumers' },
    { TENANT_ID: 'test/../common' },
    { SERVER_URI: '' },
    { SERVER_URI: 'invalid' },
    { SERVER_URI: 'https://user@example.com' },
    { SERVER_URI: 'https://example.com/nested' },
    { SERVER_URI: 'http://example.com' },
])('preserves a pending sign-in when settings are invalid (%j)', async (settings) => {
    const session = await begin();
    const env = process.env;
    process.env = { ...env, ...settings };
    try {
        await expect(issueVerificationLink(discordId)).rejects.toThrow();
        expect((await visit(session.url)).status).toBe(503);
    } finally {
        process.env = env;
    }
    expect(await complete(session)).toBe(success);
});

it('links a first-time user without exposing pending credentials on ordinary profile reads', async () => {
    await UserModel.deleteMany({});
    const session = await begin();
    const unverified = await UserModel.findOne({ discordId }).lean();
    expect(unverified?.verified).toBe(false);
    expect(unverified).not.toHaveProperty('verifyLinkHash');
    expect(unverified).not.toHaveProperty('verifyAttempts');
    expect(await complete(session)).toBe(success);
    const users = await UserModel.find({ discordId }).lean();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ verified: true, uwid: 'new' });
    expect(await readMetric('profiles_saved_total', { kind: 'new' })).toBe(1);
});

it('rejects retired buttons, absent, malformed or unknown state before calling Microsoft', async () => {
    expect(await (await visit('https://example.com/verify/old-link')).text()).toContain('/verify');
    const session = await begin();
    expect(await (await request(origin + '/authorize?code=test')).text()).toContain('/verify');
    expect(await complete({ state: 'wrong' })).toContain('/verify');
    expect(await complete({ state: 'x'.repeat(43) })).toContain('/verify');
    expect(await complete(session, 'code=test&state=another')).toContain('/verify');
    expect(provider).not.toHaveBeenCalled();
    expect(await complete(session)).toBe(success);
});

it('ignores HEAD probes on both endpoints without starting or consuming an attempt', async () => {
    const url = await issueVerificationLink(discordId);
    expect((await visit(url, 'HEAD')).status).toBe(204);
    const untouched = await UserModel.collection.findOne({ discordId });
    expect(untouched?.verifiedClickedAt).toBeUndefined();
    expect(untouched?.verifyAttempts).toBeUndefined();
    const session = await begin(url);
    expect((await visit(url, 'HEAD')).status).toBe(204);
    expect((await callback(session, 'code=test', 'HEAD')).status).toBe(204);
    expect(provider).not.toHaveBeenCalled();
    expect(await complete(session)).toBe(success);
});

it.each([0, 1])('lets tab %i finish first and retires the other attempt', async (winner) => {
    const first = await begin();
    const second = await begin(first.url);
    expect(first.state).not.toBe(second.state);
    const challenge = (session: typeof first) => session.location.searchParams.get('code_challenge');
    expect(challenge(first)).not.toBe(challenge(second));

    const tabs = [first, second];
    expect(await complete(tabs[winner])).toBe(success);
    const form = provider.mock.calls[0][1]?.body as URLSearchParams;
    expect(hash('sha256', form.get('code_verifier')!, 'base64url')).toBe(challenge(tabs[winner]));
    expect(await complete(tabs[1 - winner])).toContain('/verify');
    expect(provider).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(1);
});

it('keeps pending attempts bounded for a repeatedly opened link', async () => {
    const first = await begin();
    for (let i = 0; i < 8; i++) await begin(first.url);
    const latest = await begin(first.url);
    const user = await UserModel.collection.findOne({ discordId });
    expect(user?.verifyAttempts).toHaveLength(8);
    expect(await complete(first)).toContain('/verify');
    expect(await complete(latest)).toBe(success);
});

it('allows a second open during the token exchange without cancelling the first sign-in', async () => {
    const session = await begin();
    provider.mockImplementationOnce(async () => {
        await begin(session.url);
        return Response.json({ access_token: 'token' });
    });
    expect(await complete(session)).toBe(success);
    expect(sync).toHaveBeenCalledTimes(1);
});

it('refreshes a private result without repeating sign-in or exposing it on the public page', async () => {
    const session = await begin();
    const key = await receipt(await callback(session));
    expect(key).not.toBe(session.state);
    expect(session.url).not.toContain(key);
    for (let i = 0; i < 2; i++) {
        const page = await request(origin + '/verified#' + key);
        expect(page.headers.has('set-cookie')).toBe(false);
        expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
        const html = await page.text();
        expect(html).toContain('/verify');
        expect(html).toContain('Return to Discord');
        expect(html).not.toContain(success);
        expect(html).not.toContain(key);
        expect(await result(key)).toMatchObject({ title: success, status: 'ready' });
    }
    for (const other of [discordId, session.state, session.url.split('/').at(-1)!, 'x'.repeat(43)]) {
        expect((await status(other)).status).toBe(404);
    }
    expect((await request(origin + '/verified/status')).status).toBe(404);
    expect(mockLogs.join('')).not.toContain(key);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(1);
});

it('keeps one user and one valid button when first-time requests overlap', async () => {
    await UserModel.deleteMany({});
    const links = await Promise.all(Array.from({ length: 6 }, () => issueVerificationLink(discordId)));
    expect(await UserModel.countDocuments({ discordId })).toBe(1);
    const responses = await Promise.all(links.map((link) => visit(link)));
    expect(responses.filter((response) => response.status === 302)).toHaveLength(1);
    await Promise.all(responses.map((response) => response.body?.cancel()));
});

it('rejects a replaced link and its pending sign-in', async () => {
    const session = await begin();
    const replacement = await issueVerificationLink(discordId);
    expect(replacement).not.toBe(session.url);
    expect(await (await visit(session.url)).text()).toContain('/verify');
    expect(await complete(session)).toContain('/verify');
    expect(provider).not.toHaveBeenCalled();
    expect(await complete(await begin(replacement))).toBe(success);
});

it('expires exactly six hours after issue, even when the link was opened later', async () => {
    const link = await issueVerificationLink(discordId);
    const issued = (await UserModel.findOne({ discordId }).lean())!.verifyRequestedAt!;
    const expires = issued.getTime() + 6 * 60 * 60 * 1000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(expires - 1);
    const session = await begin(link);
    clock.mockReturnValue(expires);
    expect(await complete(session)).toContain('/verify');
    const expired = await (await visit(link)).text();
    expect(expired).toContain('expired');
    expect(expired).toContain('/verify');
    expect(provider).not.toHaveBeenCalled();
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
});

it('checks expiry again after talking to Microsoft', async () => {
    const session = await begin();
    const issued = (await UserModel.findOne({ discordId }).lean())!.verifyRequestedAt!;
    provider.mockImplementationOnce(() => {
        jest.spyOn(Date, 'now').mockReturnValue(issued.getTime() + 6 * 60 * 60 * 1000);
        return Promise.resolve(Response.json({ access_token: 'token' }));
    });
    expect(await complete(session)).toContain('expired');
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    expect(sync).not.toHaveBeenCalled();
});

it('does not overwrite a profile if a new link is requested while Microsoft responds', async () => {
    const session = await begin();
    provider.mockImplementationOnce(async () => {
        await issueVerificationLink(discordId);
        return Response.json({ access_token: 'token' });
    });
    expect(await complete(session)).toContain('/verify');
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    expect(sync).not.toHaveBeenCalled();
});

it('allows only one successful callback and one role sync, even with concurrent requests', async () => {
    const session = await begin();
    const responses = await Promise.all([complete(session), complete(session, 'code=second-code')]);
    expect(responses.filter((text) => text === success)).toHaveLength(1);
    expect(await complete(session)).toContain('/verify');
    expect(provider).toHaveBeenCalledTimes(2);
    expect(await (await visit(session.url)).text()).toContain('/verify');
    expect(sync).toHaveBeenCalledTimes(1);
    const user = await UserModel.collection.findOne({ discordId });
    expect(user?.verifyLinkHash).toBeUndefined();
    expect(user?.verifyAttempts).toBeUndefined();
});

it('commits one profile across simultaneous valid tabs', async () => {
    const first = await begin();
    const second = await begin(first.url);
    const results = await Promise.all([complete(first), complete(second, 'code=other-code')]);
    expect(results.filter((text) => text === success)).toHaveLength(1);
    expect(sync).toHaveBeenCalledTimes(1);
});

it.each([
    ['error=access_denied', 'cancelled'],
    ['error=temporarily_unavailable&error_description=private', 'Microsoft sign-in is temporarily unavailable'],
    ['error=server_error&code=test-code', 'Microsoft sign-in is temporarily unavailable'],
    ['error=unknown', 'Microsoft couldn’t'],
    ['code=', 'interrupted'],
])('handles %s without consuming the link or retrying the same state', async (query, message) => {
    const first = await begin();
    const second = await begin(first.url);
    const result = await complete(first, query);
    expect(result).toContain(message);
    expect(result).toContain('Discord');
    expect(result).not.toContain('private');
    expect(await complete(first)).toContain('/verify');
    expect(provider).not.toHaveBeenCalled();
    expect(await complete(second)).toBe(success);
    const reason = query === 'error=access_denied' ? 'cancelled' : query === 'code=' ? 'interrupted' : 'provider_error';
    expect(await readMetric('sign_in_callbacks_total', { issuer: 'primary' })).toBe(2);
    expect(await readMetric('sign_in_results_total', { result: reason })).toBe(1);
});

it('handles database failures on entry and callback without exposing details or losing the link', async () => {
    const url = await issueVerificationLink(discordId);
    const unavailable = () => {
        throw new Error('sensitive database details');
    };
    jest.spyOn(UserModel, 'updateOne').mockImplementationOnce(unavailable);
    const entry = await visit(url);
    expect(entry.status).toBe(503);
    expect(await entry.text()).toContain('select Verify');
    const session = await begin(url);
    jest.spyOn(UserModel, 'findOneAndUpdate').mockImplementationOnce(unavailable);
    const response = await callback(session);
    expect(response.status).toBe(503);
    const message = await response.text();
    expect(message).toContain('select Verify');
    expect(message + mockLogs.join('')).not.toContain('sensitive database details');
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    expect(provider).not.toHaveBeenCalled();
    expect(await complete(await begin(url))).toBe(success);
    expect(await readMetric('verification_entry_total', { event: 'start_failed' })).toBe(1);
    expect(await readMetric('verification_entry_total', { event: 'claim_failed' })).toBe(1);
});

it.each([
    [400, JSON.stringify({ error: 'invalid_grant', error_description: 'private details' }), 'invalid_grant'],
    [401, JSON.stringify({ error: 'invalid_client', error_description: 'private details' }), 'invalid_client'],
    [500, JSON.stringify({ error: 'invalid_client' }), 'token_failed'],
    [400, JSON.stringify({ error: 'invalid_client', extra: 'x'.repeat(8192) }), 'token_failed'],
    [400, 'private details', 'token_failed'],
    [200, '"invalid_client"', 'token_failed'],
] as const)('bounds and classifies a token rejection with HTTP %i', async (status, body, reason) => {
    const session = await begin();
    provider.mockResolvedValueOnce(new Response(body, { status }));
    expect(await complete(session)).toContain('temporarily unavailable');
    expect(provider).toHaveBeenCalledTimes(1);
    expect(await readMetric('sign_in_results_total', { issuer: 'primary', result: reason })).toBe(1);
    expect(mockLogs.join('')).not.toContain('private details');
    expect(sync).not.toHaveBeenCalled();
});

it('only attributes invalid credentials to the token exchange, never to callback parameters or Graph', async () => {
    const first = await begin();
    await complete(first, 'error=invalid_client');
    provider
        .mockResolvedValueOnce(Response.json({ access_token: 'private-token' }))
        .mockResolvedValueOnce(Response.json({ error: 'invalid_client' }, { status: 401 }));
    await complete(await begin(first.url));
    expect(await readMetric('sign_in_results_total', { result: 'provider_error' })).toBe(1);
    expect(await readMetric('sign_in_results_total', { result: 'graph_failed' })).toBe(1);
    expect(await readMetric('last_invalid_client_timestamp_seconds')).toBe(0);
    expect(sync).not.toHaveBeenCalled();
});

it('records an unexpected error after claiming the callback exactly once', async () => {
    const session = await begin();
    jest.spyOn(microsoft, 'microsoftProfile').mockRejectedValueOnce(new Error('private profile details'));
    expect(await complete(session)).toContain('temporarily unavailable');
    expect(await readMetric('sign_in_results_total', { result: 'unexpected' })).toBe(1);
    expect(await readMetric('verification_entry_total', { event: 'claim_failed' })).toBe(0);
    expect(mockLogs.join('')).not.toContain('private profile details');
    expect(sync).not.toHaveBeenCalled();
});

it('reports an unsuccessful profile save separately and allows a fresh attempt', async () => {
    const session = await begin();
    jest.spyOn(UserModel, 'updateOne').mockImplementationOnce(() => {
        throw new Error('sensitive database details');
    });
    expect(await complete(session)).toContain('temporarily unavailable');
    expect(await readMetric('sign_in_results_total', { result: 'save_failed' })).toBe(1);
    expect(await readMetric('sign_in_results_total', { result: 'linked' })).toBe(0);
    expect(mockLogs.join('')).not.toContain('sensitive database details');
    expect(sync).not.toHaveBeenCalled();
    expect(await complete(await begin(session.url))).toBe(success);
});

it('allows retry after cancellation or provider failure without replacing the previous profile', async () => {
    const session = await begin();
    expect(await complete(session, 'error=access_denied')).toContain('cancelled');
    expect(provider).not.toHaveBeenCalled();
    provider.mockResolvedValueOnce(Response.json({ error: 'sensitive-response' }, { status: 400 }));
    expect(await complete(await begin(session.url))).toContain('temporarily unavailable');
    expect(mockLogs.join('')).not.toContain('sensitive-response');
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    expect(sync).not.toHaveBeenCalled();
    expect(await complete(await begin(session.url))).toBe(success);
});

it.each([
    { createdDateTime: null },
    { createdDateTime: 'invalid' },
    { createdDateTime: '1970-01-01T00:00:00Z' },
    { department: undefined },
    { department: '  ' },
    { userPrincipalName: '@uwaterloo.ca' },
    { userPrincipalName: 'external#EXT#@waterloo.onmicrosoft.com' },
    { userPrincipalName: 'student@uwaterloo.ca.example.com' },
])('keeps the previous profile and roles if Microsoft sends %j', async (bad) => {
    microsoftReturns({ ...graph, ...bad });
    expect(await complete(await begin())).toContain('incomplete Waterloo profile');
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    expect(sync).not.toHaveBeenCalled();
});

it('clears absent optional attributes when linking another account', async () => {
    expect(await complete(await begin())).toBe(success);
    const user = await UserModel.findOne({ discordId }).lean();
    expect(user).toMatchObject({ verified: true, department: 'CS', uwid: 'new', o365CreatedDate: new Date(graph.createdDateTime) });
    expect(user?.givenName).toBeUndefined();
    expect(user?.surname).toBeUndefined();
    expect(user?.refreshToken).toBeUndefined();
    expect(user?.refreshTokenClientId).toBeUndefined();
    expect(sync).toHaveBeenCalledTimes(1);
});

it('keeps a successful link even if Discord sync fails', async () => {
    sync.mockRejectedValue(new Error('unavailable'));
    microsoftReturns({ ...graph, givenName: 'New', surname: 'Student' });
    const key = await receipt(await callback(await begin()));
    expect(await result(key)).toMatchObject({ status: 'notice', message: expect.stringContaining('/verify') });
    expect(await readMetric('sign_in_results_total', { result: 'linked' })).toBe(1);
    expect(await readMetric('post_link_checks_total', { result: 'interrupted' })).toBe(1);
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject({
        verified: true,
        uwid: 'new',
        givenName: 'New',
        surname: 'Student',
    });
});

it('times out a slow update without losing its eventual result and expires it after five minutes', async () => {
    const session = await begin();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assignAllRoles>>>();
    sync.mockReturnValueOnce(pending.promise);
    const key = await receipt(await callback(session));
    expect((await result(key)).status).toBe('checking');
    clock.mockReturnValue(now + 30_000);
    expect(await result(key)).toMatchObject({ status: 'notice', message: expect.stringContaining('/verify') });
    sync.mock.calls[0][2]!.onResult!(guildId, { name: 'CS Club', roles: ['Student'] });
    pending.resolve(syncResult);
    expect((await result(key)).status).toBe('ready');
    clock.mockReturnValue(now + 5 * 60_000);
    expect((await status(key)).status).toBe(404);
    expect(sync).toHaveBeenCalledTimes(1);
});

it('keeps the starting server visible while other checks finish, even if one fails', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assignAllRoles>>>();
    sync.mockReturnValueOnce(pending.promise);
    const key = await receipt(await callback(await begin(await issueVerificationLink(discordId, guildId))));
    const options = sync.mock.calls[0][2]!;
    expect(options.firstGuildId).toBe(guildId);
    const report = options.onResult!;
    report(guildId, { name: 'CS Club', roles: ['Student'] });
    const ready = await result(key);
    expect(ready).toMatchObject({ status: 'ready', title: success, server: 'CS Club', roles: ['Student'], checking: true, servers: [] });
    report('missing', { error: 'not-a-member' });
    report('unconfirmed', { error: 'lookup-failed' });
    report('other', { name: 'MathSoc', error: 'update-failed' });
    const partial = await result(key);
    expect(partial).toMatchObject({
        checking: true,
        server: 'CS Club',
        servers: [{ server: 'MathSoc', title: 'Couldn’t update your roles', message: expect.stringContaining('/verify') }],
    });
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    expect(await result(key)).toEqual({ ...partial, checking: false, note: expect.stringContaining('taking longer') });
    pending.reject(new Error('sensitive error from another server'));
    expect(await result(key)).toEqual({ ...partial, checking: false, note: expect.stringContaining('couldn’t be checked') });
    expect(mockLogs.join('')).not.toContain('sensitive error');
    expect(sync).toHaveBeenCalledTimes(1);
});

async function signInWithResults(updates: ServerRoleUpdate[], startingGuild?: string) {
    sync.mockImplementationOnce((_client, _discordId, options) => {
        updates.forEach((update, index) => options!.onResult!(index === 0 ? guildId : `other-${index}`, update));
        return Promise.resolve(syncResult);
    });
    const session = await begin(await issueVerificationLink(discordId, startingGuild));
    return result(await receipt(await callback(session)));
}

it.each<[ServerRoleUpdate, string]>([
    [{ error: 'partial-update', name: 'CS Club' }, 'Only some roles changed'],
    [{ error: 'banned', name: 'CS Club' }, 'Roles are on hold'],
    [{ error: 'lookup-failed' }, 'Couldn’t check your roles'],
    [{ error: 'not-a-member' }, 'Join the server first'],
    [{ error: 'disabled' }, 'Verification is off'],
])('keeps the profile and reports the requested server outcome (%#)', async (outcome, title) => {
    const view = await signInWithResults([outcome], guildId);
    expect(view).toMatchObject({ status: 'notice', title });
    expect(view.server).toBe(outcome.name);
    expect(JSON.stringify(view)).not.toMatch(/@uwaterloo|100000000000000001|200000000000000002/);
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject({ verified: true, uwid: 'new' });
});

it('does not substitute a different server’s success when the requesting server is missing', async () => {
    const key = await receipt(await callback(await begin(await issueVerificationLink(discordId, 'missing'))));
    expect(await result(key)).toMatchObject({ status: 'notice', message: expect.stringContaining('/verify') });
});

it('explains when no servers use verification', async () => {
    const view = await signInWithResults([]);
    expect(view).toMatchObject({ title: 'No servers to update', note: '', servers: [] });
});

it('keeps a successful DM result when membership in another server could not be confirmed', async () => {
    const view = await signInWithResults([{ name: 'CS Club', roles: ['Student'] }, { error: 'lookup-failed' }]);
    expect(view).toMatchObject({
        title: success,
        note: expect.stringContaining('couldn’t be checked'),
        servers: [{ server: 'CS Club', roles: ['Student'] }],
    });
});

it('offers a retry when no DM server lookup succeeds', async () => {
    const view = await signInWithResults([{ error: 'lookup-failed' }]);
    expect(view).toMatchObject({ title: 'Couldn’t check your roles', message: expect.stringContaining('/verify'), note: '', servers: [] });
});

it('distinguishes servers without a matching rule from failed role checks', async () => {
    const view = await signInWithResults([
        { name: 'CS Club', roles: ['Student'] },
        { name: 'MathSoc', noMatch: true },
        { name: 'Book Club', roles: [] },
    ]);
    expect(view).toMatchObject({
        title: success,
        servers: [
            { server: 'CS Club', status: 'ready' },
            { server: 'MathSoc', status: 'no-match', title: 'No matching roles' },
            { server: 'Book Club', status: 'ready', title: success },
        ],
    });
});

it.each([undefined, guildId])('explains when no roles match after sign-in from %s', async (server) => {
    const view = await signInWithResults([{ name: 'CS Club', noMatch: true }], server);
    expect(view).toMatchObject({ status: 'no-match', title: 'No matching roles', message: expect.stringContaining('admin') });
});

it.each([undefined, guildId])('confirms verification when a server only assigns unverified roles, starting from %s', async (server) => {
    const view = await signInWithResults([{ name: 'CS Club', roles: [] }], server);
    expect(view).toMatchObject({ status: 'ready', title: success });
});

it('shows confirmed servers and roles when sign-in started in DMs', async () => {
    const view = await signInWithResults([
        { name: 'CS Club', roles: ['Student'] },
        { name: 'Other server', error: 'banned' },
        { error: 'lookup-failed' },
    ]);
    expect(view).toMatchObject({
        fromDM: true,
        status: 'notice',
        note: expect.stringContaining('couldn’t be checked'),
        checking: false,
        servers: [
            { server: 'CS Club', roles: ['Student'] },
            { server: 'Other server', status: 'notice' },
        ],
    });
});
