import type { Request, Response } from 'express';
import axios from 'axios';
import { AES } from 'crypto-js';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect, connection } from 'mongoose';
import UserModel from '#models/user.model';
import { assignAllRoles } from '#services/roleAssignmentService';
import { authorize } from './index';

jest.mock('axios');
jest.mock('#services/roleAssignmentService', () => ({ assignAllRoles: jest.fn() }));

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
let mongo: MongoMemoryServer;
beforeAll(async () => {
    process.env = {
        ...originalEnv,
        AES_PASSPHRASE: 'local-test',
        CLIENT_ID: 'test',
        CLIENT_SECRET: 'test',
        TENANT_ID: 'test',
        SERVER_URI: 'https://example.com',
    };
    mongo = await MongoMemoryServer.create();
    await connect(mongo.getUri());
}, 60000);
afterAll(async () => {
    process.env = originalEnv;
    await connection.close();
    await mongo.stop();
});
beforeEach(async () => {
    jest.resetAllMocks();
    await UserModel.deleteMany({});
    await UserModel.create(old);
    (axios.post as jest.Mock).mockResolvedValue({ data: { access_token: 'token' } });
    jest.mocked(assignAllRoles).mockResolvedValue({
        changed: 1,
        unchanged: 0,
        blocked: 0,
        failed: 0,
        skipped: 0,
        noMatch: 0,
        affectedServers: [],
    });
});

const success = "You've been verified successfully! You can close this window and return to Discord.";

async function link(profile: object, send = jest.fn()) {
    (axios.get as jest.Mock).mockResolvedValue({ data: profile });
    const state = AES.encrypt(`${discordId}-sebot`, 'local-test').toString();
    const req = { query: { code: 'test-code', state }, client: {}, log: { error: jest.fn() } } as unknown as Request;
    await authorize(req, { send } as unknown as Response);
    expect(send).toHaveBeenCalledTimes(1);
    return send.mock.calls[0][0];
}

it.each([
    { createdDateTime: null },
    { createdDateTime: 'invalid' },
    { createdDateTime: '1970-01-01T00:00:00Z' },
    { department: undefined },
    { department: '  ' },
    { userPrincipalName: '@uwaterloo.ca' },
])('keeps the previous profile and roles if Microsoft sends %j', async (bad) => {
    const response = await link({ ...graph, ...bad });
    expect(response).toContain('incomplete Waterloo profile');
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject(old);
    expect(assignAllRoles).not.toHaveBeenCalled();
});

it('clears absent optional attributes when linking another account', async () => {
    expect(await link(graph)).toBe(success);
    const user = await UserModel.findOne({ discordId }).lean();
    expect(user).toMatchObject({ verified: true, department: 'CS', uwid: 'new', o365CreatedDate: new Date(graph.createdDateTime) });
    expect(user?.givenName).toBeUndefined();
    expect(user?.surname).toBeUndefined();
    expect(user?.refreshToken).toBeUndefined();
    expect(assignAllRoles).toHaveBeenCalledTimes(1);
});

it('keeps a successful link even if Discord sync fails', async () => {
    jest.mocked(assignAllRoles).mockRejectedValue(new Error('unavailable'));
    const response = await link({ ...graph, givenName: 'New', surname: 'Student' });
    expect(response).toBe(success);
    expect(await UserModel.findOne({ discordId }).lean()).toMatchObject({
        verified: true,
        uwid: 'new',
        givenName: 'New',
        surname: 'Student',
    });
});

it('answers as soon as the profile is saved, even when some servers cannot update', async () => {
    const send = jest.fn();
    const sync = jest.mocked(assignAllRoles);
    sync.mockResolvedValueOnce({
        changed: 1,
        unchanged: 0,
        failed: 1,
        blocked: 1,
        skipped: 0,
        noMatch: 0,
        affectedServers: ['MathSoc', 'CS Club'],
    });
    expect(await link(graph, send)).toBe(success);
    expect(send.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]);
});
