import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import UserModel from '#models/user.model';
import { assignAllRoles } from '#services/roleAssignmentService';
import { issueVerificationLink } from '#services/verificationLinks';
import { WebApp } from '../app';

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
};
const graph = { userPrincipalName: 'new@uwaterloo.ca', department: 'CS', createdDateTime: '2023-06-02T00:00:00Z' };
const success = "You've been verified successfully! You can close this window and return to Discord.";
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
    server = new WebApp({} as Client).app.listen(0, '127.0.0.1');
    await once(server, 'listening');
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
    sync.mockReset().mockResolvedValue(syncResult);
    provider = jest.spyOn(globalThis, 'fetch').mockImplementation((url) => {
        const data = String(url).endsWith('/token') ? { access_token: 'test-access-token' } : graph;
        return Promise.resolve(Response.json(data));
    });
    await UserModel.deleteMany({});
    await UserModel.create(old);
});

afterEach(() => jest.restoreAllMocks());

function visit(link: string) {
    return request(origin + new URL(link).pathname, { redirect: 'manual' });
}

async function begin(link?: string) {
    const url = link ?? (await issueVerificationLink(discordId));
    const redirect = await visit(url);
    expect(redirect.status).toBe(302);
    const location = new URL(redirect.headers.get('location')!);
    const cookie = redirect.headers.get('set-cookie')!;
    const state = location.searchParams.get('state')!;
    return { url, location, cookie: cookie.split(';')[0], setCookie: cookie, state };
}

function complete({ cookie, state }: { cookie: string; state: string }, query = 'code=test-code') {
    return request(`${origin}/authorize?${query}&state=${state}`, { headers: { Cookie: `other=abc; ${cookie}` } }).then((r) => r.text());
}

function microsoftReturns(profile: object) {
    provider.mockResolvedValueOnce(Response.json({ access_token: 'test-access-token' })).mockResolvedValueOnce(Response.json(profile));
}

it('redirects with separate browser and provider secrets and does not log credentials', async () => {
    const session = await begin();
    const linkToken = session.url.split('/').at(-1)!;
    expect(linkToken).toMatch(/^[\w-]{43}$/);
    expect(session.location.origin).toBe('https://login.microsoftonline.com');
    expect(session.location.searchParams.get('redirect_uri')).toBe('https://example.com/authorize');
    expect(session.location.href).not.toContain(linkToken);
    expect(session.state).toMatch(/^[\w-]{43}$/);
    expect(session.setCookie).toContain('HttpOnly');
    expect(session.setCookie).toContain('Secure');
    expect(session.setCookie).toContain('SameSite=Lax');
    const stored = JSON.stringify(await UserModel.collection.findOne({ discordId }));
    expect(stored).not.toContain(linkToken);
    expect(stored).not.toContain(session.state);
    expect(await complete(session)).toBe(success);
    const [url, options] = provider.mock.calls[0];
    expect(url).toBe('https://login.microsoftonline.com/test/oauth2/v2.0/token');
    expect(options?.method).toBe('POST');
    expect((options?.body as URLSearchParams).get('code')).toBe('test-code');
    expect(provider.mock.calls[1][1]?.headers).toEqual({ Authorization: 'Bearer test-access-token' });
    expect(mockLogs.length).toBeGreaterThan(0);
    for (const value of [linkToken, session.state, session.cookie.split('=')[1], 'test-code', 'test-secret', 'test-access-token']) {
        expect(mockLogs.join('')).not.toContain(value);
    }
});

it('links a first-time user without exposing pending credentials on ordinary profile reads', async () => {
    await UserModel.deleteMany({});
    const session = await begin();
    const unverified = await UserModel.findOne({ discordId }).lean();
    expect(unverified?.verified).toBe(false);
    expect(unverified).not.toHaveProperty('verifyLinkHash');
    expect(unverified).not.toHaveProperty('verifyStateHash');
    expect(await complete(session)).toBe(success);
    const users = await UserModel.find({ discordId }).lean();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ verified: true, uwid: 'new' });
});

it('rejects retired buttons, missing cookies, different browsers and mismatched state before calling Microsoft', async () => {
    expect(await (await visit('https://example.com/verify/old-link')).text()).toContain('/verify');
    const session = await begin();
    expect(await complete({ ...session, cookie: '' })).toContain('same browser');
    expect(await complete({ ...session, cookie: session.cookie + 'x' })).toContain('/verify');
    expect(await complete({ ...session, state: 'wrong' })).toContain('/verify');
    expect(provider).not.toHaveBeenCalled();
    expect(await complete(session)).toBe(success);
});

it('keeps one user and one valid button when first-time requests overlap', async () => {
    await UserModel.deleteMany({});
    const links = await Promise.all(Array.from({ length: 6 }, () => issueVerificationLink(discordId)));
    expect(await UserModel.countDocuments({ discordId })).toBe(1);
    const responses = await Promise.all(links.map(visit));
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
    expect(await (await visit(session.url)).text()).toContain('/verify');
    expect(sync).toHaveBeenCalledTimes(1);
    const user = await UserModel.collection.findOne({ discordId });
    expect(user?.verifyLinkHash).toBeUndefined();
    expect(user?.verifyStateHash).toBeUndefined();
});

it('allows retry after cancellation or provider failure without replacing the previous profile', async () => {
    const session = await begin();
    expect(await complete(session, 'error=access_denied')).toContain('cancelled');
    expect(provider).not.toHaveBeenCalled();
    provider.mockResolvedValueOnce(Response.json({ error: 'sensitive-response' }, { status: 400 }));
    expect(await complete(await begin(session.url))).toContain('error verifying');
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
    expect(sync).toHaveBeenCalledTimes(1);
});

it('keeps a successful link even if Discord sync fails', async () => {
    sync.mockRejectedValue(new Error('unavailable'));
    microsoftReturns({ ...graph, givenName: 'New', surname: 'Student' });
    expect(await complete(await begin())).toBe(success);
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject({
        verified: true,
        uwid: 'new',
        givenName: 'New',
        surname: 'Student',
    });
});

it('answers as soon as the profile is saved, even while Discord is still syncing', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assignAllRoles>>>();
    sync.mockReturnValueOnce(pending.promise);
    try {
        expect(await complete(await begin())).toBe(success);
        expect(sync).toHaveBeenCalledTimes(1);
    } finally {
        pending.resolve({ ...syncResult, failed: 1, affectedServers: ['MathSoc'] });
    }
});
