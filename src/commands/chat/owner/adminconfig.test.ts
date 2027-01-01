import { logger } from '#util/logger';
import { type APIEmbed, ChatInputCommandInteraction, MessageFlags } from 'discord.js';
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

async function adminConfig(subcommand: 'view' | 'set' | 'delete', options: Record<string, string> = {}): Promise<APIEmbed> {
    const editReply = jest.fn();
    const deferReply = jest.fn();
    const interaction = { user: { id: 'owner' }, editReply, deferReply } as unknown as ChatInputCommandInteraction;
    const args = {
        getSubcommand: () => subcommand,
        getString: (option: string) => options[option] ?? null,
    } as unknown as Parameters<AdminConfig['execute']>[1];
    await command.execute(interaction, args);
    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const message = editReply.mock.calls[0][0];
    const embed = typeof message === 'string' ? { description: message } : message.embeds[0].toJSON();
    expect(JSON.stringify(embed)).not.toMatch(/waterloo-secret|backup-secret/);
    return embed;
}

async function changeMode(value: string | null) {
    const key = VERIFICATION_APP_KEY;
    const reply = value === null ? await adminConfig('delete', { key }) : await adminConfig('set', { key, value });
    return reply.description;
}

it('denies the switch to anyone other than the bot owner', async () => {
    const reply = jest.fn();
    const other = { user: { id: 'student' }, guild: {}, member: {}, channel: {}, reply } as unknown as ChatInputCommandInteraction;
    expect(await command.checkCommandPermissions(other)).toBe(false);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
});

it('shows the default without requiring backup credentials or creating a flag', async () => {
    delete process.env.FALLBACK_CLIENT_ID;
    delete process.env.FALLBACK_CLIENT_SECRET;
    const { description } = await adminConfig('view');
    expect(description).toContain('`primary` (default)');
    expect(description).toContain('Waterloo');
    expect(description).not.toContain('FALLBACK_CLIENT');
    expect(await AdminConfigCache.getConfig(VERIFICATION_APP_KEY)).toBeNull();
});

it('shows the saved mode once, with its comment and other saved flags', async () => {
    await AdminConfigCache.setConfig('other', 'on', 'Keep this');
    await AdminConfigCache.setConfig(VERIFICATION_APP_KEY, 'owner', 'Trial');
    const { description, fields } = await adminConfig('view');
    expect(description).toContain('`owner`');
    expect(description).toContain('/reverify');
    expect(description).toContain('Trial');
    expect(description).not.toContain('(default)');
    expect(fields).toEqual([expect.objectContaining({ name: 'other', value: expect.stringContaining('Keep this') })]);
});

it('shows the selected mode and the missing setting if a secret disappears after a switch', async () => {
    await changeMode('fallback');
    delete process.env.FALLBACK_CLIENT_SECRET;
    const { description } = await adminConfig('view');
    expect(description).toContain('`fallback`');
    expect(description).toContain('FALLBACK_CLIENT_SECRET');
    expect(description).not.toMatch(/FALLBACK_CLIENT_ID|TENANT_ID|SERVER_URI/);
    expect(await verificationMode()).toBe('fallback');
    await changeMode(null);
    expect((await adminConfig('view')).description).toContain('`primary` (default)');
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
    ['false', {}, /primary.*owner.*fallback/],
    ['owner', { OWNER_ID: '' }, /OWNER_ID/],
    ['fallback', { FALLBACK_CLIENT_ID: 'WATERLOO' }, /FALLBACK_CLIENT_ID.*differ.*CLIENT_ID/],
    ['fallback', { FALLBACK_CLIENT_SECRET: ' ' }, /FALLBACK_CLIENT_SECRET/],
    ['owner', { FALLBACK_CLIENT_ID: '', FALLBACK_CLIENT_SECRET: '' }, /FALLBACK_CLIENT_ID and FALLBACK_CLIENT_SECRET/],
    ['fallback', { TENANT_ID: 'common' }, /TENANT_ID.*Waterloo/],
    ['primary', { SERVER_URI: 'https://example.com/path' }, /SERVER_URI.*base URL/],
    ['primary', { SERVER_URI: 'http://example.com' }, /HTTPS.*SERVER_URI/],
] as const)('explains why %s with %j is invalid without changing sign-in', async (mode, environment, reason) => {
    Object.assign(process.env, environment);
    const message = await changeMode(mode);
    expect(message).toContain('hasn’t changed');
    expect(message).toMatch(reason);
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

it('logs only a validated Microsoft mode after saving, including when restoring the default', async () => {
    const log = jest.mocked(logger.info).mockClear();
    await adminConfig('set', { key: 'other-setting', value: 'secret', comment: 'private' });
    await adminConfig('delete', { key: 'other-setting' });
    await changeMode('arbitrary');
    expect(log).not.toHaveBeenCalled();
    await adminConfig('set', { key: VERIFICATION_APP_KEY, value: 'fallback', comment: 'private' });
    await changeMode(null);
    expect(log.mock.calls).toEqual([
        [{ mode: 'fallback' }, 'Microsoft sign-in mode changed'],
        [{ mode: 'primary' }, 'Microsoft sign-in mode reset'],
    ]);
});
