import { ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import type Client from '#src/Client';
import { AdminConfigCache } from '#util/adminConfigCache';
import { verificationMode, VERIFICATION_APP_KEY } from '#services/verificationSettings';
import { AdminConfig } from './adminconfig';

jest.mock('#models/adminConfig.model', () => ({ findOneAndUpdate: jest.fn() }));
jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

const originalEnv = process.env;
const command = new AdminConfig({ isOwner: () => false } as unknown as Client);

beforeEach(() => {
    process.env = {
        ...originalEnv,
        OWNER_ID: 'owner',
        TENANT_ID: 'uwaterloo.ca',
        SERVER_URI: 'https://example.com',
        CLIENT_ID: 'waterloo',
        CLIENT_SECRET: 'waterloo-secret',
        FALLBACK_CLIENT_ID: 'backup',
        FALLBACK_CLIENT_SECRET: 'backup-secret',
    };
    AdminConfigCache.updateCache({ configs: new Map() });
});

afterEach(() => {
    process.env = originalEnv;
});

async function changeMode(value: string | null) {
    const editReply = jest.fn();
    const deferReply = jest.fn();
    const interaction = { user: { id: 'owner' }, editReply, deferReply } as unknown as ChatInputCommandInteraction;
    const args = {
        getSubcommand: () => (value === null ? 'delete' : 'set'),
        getString: (option: string) => ({ key: VERIFICATION_APP_KEY, value })[option] ?? null,
    } as unknown as Parameters<AdminConfig['execute']>[1];
    await command.execute(interaction, args);
    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const message = editReply.mock.calls[0][0];
    return typeof message === 'string' ? message : message.embeds[0].toJSON().description;
}

it('denies the switch to anyone other than the bot owner', async () => {
    const reply = jest.fn();
    const other = { user: { id: 'student' }, guild: {}, member: {}, channel: {}, reply } as unknown as ChatInputCommandInteraction;
    expect(await command.checkCommandPermissions(other)).toBe(false);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
});

it('supports a personal trial, global switch and rollback through the existing owner command', async () => {
    expect(await verificationMode()).toBe('primary');
    expect(await changeMode('owner')).toContain('/reverify');
    expect(await verificationMode()).toBe('owner');
    expect(await changeMode('fallback')).toContain('Everyone');
    expect(await verificationMode()).toBe('fallback');
    expect(await changeMode('primary')).toContain('Waterloo');
    expect(await verificationMode()).toBe('primary');
    await changeMode('fallback');
    await changeMode(null);
    expect(await verificationMode()).toBe('primary');
});

it.each([
    ['false', {}],
    ['owner', { OWNER_ID: '' }],
    ['fallback', { FALLBACK_CLIENT_ID: 'WATERLOO' }],
    ['fallback', { FALLBACK_CLIENT_SECRET: ' ' }],
    ['fallback', { TENANT_ID: 'common' }],
] as const)('rejects %s with %j without changing sign-in', async (mode, environment) => {
    Object.assign(process.env, environment);
    expect(await changeMode(mode)).toContain('hasn’t changed');
    expect(await AdminConfigCache.getConfig(VERIFICATION_APP_KEY)).toBeNull();
});

it('allows switching away from an unavailable client and blocks an invalid rollback', async () => {
    delete process.env.CLIENT_SECRET;
    await changeMode('fallback');
    expect(await verificationMode()).toBe('fallback');
    expect(await changeMode(null)).toContain('CLIENT_SECRET');
    expect(await verificationMode()).toBe('fallback');
    process.env.CLIENT_SECRET = 'replaced';
    delete process.env.FALLBACK_CLIENT_SECRET;
    await changeMode('primary');
    expect(await verificationMode()).toBe('primary');
});
