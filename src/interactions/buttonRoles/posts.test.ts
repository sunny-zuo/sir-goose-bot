import {
    ButtonInteraction,
    ChannelType,
    GuildMember,
    PermissionFlagsBits,
    PermissionsBitField,
    RESTJSONErrorCodes,
    Role,
} from 'discord.js';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import ButtonRoleModel from '#models/buttonRole.model';
import { publicRoleButtons, roleButtonId } from '#util/messageComponents';
import { ButtonRole } from '../button/buttonRole';
import { BUTTON_ROLE_PERMISSIONS, loadPost, refreshRolePosts, savePost } from './posts';

jest.mock('#util/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }));

let mongo: MongoMemoryServer;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await connect(mongo.getUri());
}, 60000);
afterAll(async () => {
    await connection.close();
    await mongo.stop();
});
beforeEach(async () => {
    await ButtonRoleModel.deleteMany({});
});
afterEach(() => jest.restoreAllMocks());

const original = { rows: [['3'], ['2', '1']], message: 'Choose your roles.' };
const next = { rows: [['1', '4'], ['2']], message: 'Join a group.' };
const target = { messageId: 'posted', original };
const stored = {
    guildId: 'server',
    channelId: 'channel',
    messageId: 'posted',
    roles: [
        { id: '1', name: 'CS' },
        { id: '2', name: 'CS' },
        { id: '3', name: 'Math' },
    ],
};

function setup() {
    const roles = new Map(
        [...stored.roles, { id: '4', name: 'a'.repeat(100) }].map((r) => [r.id, { ...r, editable: true, managed: false }])
    );
    const edit = jest.fn();
    const message = {
        id: 'posted',
        url: 'https://discord.com/post',
        author: { id: 'goose' },
        edit,
        delete: jest.fn(),
        embeds: [{ description: original.message }],
        components: [] as ReturnType<typeof publicRoleButtons>,
    };
    edit.mockResolvedValue(message);
    const channel = {
        isSendable: () => true,
        isTextBased: () => true,
        isThread: () => false,
        permissionsFor: jest.fn().mockReturnValue(new PermissionsBitField(PermissionFlagsBits.Administrator)),
        messages: { fetch: jest.fn().mockResolvedValue(message) },
        send: jest.fn().mockResolvedValue(message),
    };
    const guild = {
        id: stored.guildId,
        ownerId: 'owner',
        client: { user: { id: 'goose' } },
        channels: { fetch: jest.fn().mockResolvedValue(channel) },
        roles: { fetch: jest.fn((id?: string) => Promise.resolve(id ? roles.get(id) : roles)) },
    };
    const compare = jest.fn().mockReturnValue(1);
    const member = {
        guild,
        id: 'admin',
        permissions: new PermissionsBitField(BUTTON_ROLE_PERMISSIONS),
        roles: { highest: { comparePositionTo: compare }, cache: new Map(), add: jest.fn(), remove: jest.fn() },
    } as unknown as GuildMember;
    async function existing() {
        const doc = await ButtonRoleModel.create(stored);
        message.components = publicRoleButtons(original.rows, doc.id, doc.roles);
        return doc;
    }
    async function click(args: string) {
        const editReply = jest.fn();
        const interaction = {
            inCachedGuild: () => true,
            guild,
            member,
            message,
            channelId: 'channel',
            deferReply: jest.fn(),
            editReply,
        };
        await new ButtonRole({} as Client).execute(interaction as unknown as ButtonInteraction, args);
        expect(editReply).toHaveBeenCalledTimes(1);
        return editReply.mock.calls[0][0].embeds[0].toJSON().description;
    }
    return { member, guild, roles, channel, message, existing, compare, click };
}

it('stores the real message and full names, enforces exactly 50 posts and never inserts a placeholder', async () => {
    const { member, channel, message } = setup();
    await ButtonRoleModel.insertMany(Array.from({ length: 49 }, (_, i) => ({ ...stored, messageId: String(i) })));
    expect(await savePost(member, 'channel', next)).toBe(message);
    const doc = await ButtonRoleModel.findOne({ messageId: 'posted' }).orFail();
    expect(doc.roles.map((r) => r.id)).toEqual(['1', '4', '2']);
    expect(doc.roles[1].name).toHaveLength(100);
    const payload = channel.send.mock.calls[0][0];
    expect(payload.embeds[0].toJSON()).toMatchObject({ description: next.message, color: 0x2f3136 });
    expect(payload.components[0].toJSON().components[1]).toMatchObject({
        custom_id: roleButtonId('4', doc.id),
        label: 'a'.repeat(79) + '…',
    });
    expect(await savePost(member, 'channel', next)).toMatchObject({ error: expect.stringMatching(/50/) });
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(await ButtonRoleModel.countDocuments()).toBe(50);
});

it('revalidates the actor, roles, channel access, duplicates and nonempty layout before posting', async () => {
    const { member, channel, roles, compare } = setup();
    const save = (...ids: string[]) => savePost(member, 'channel', { message: 'test', rows: ids.length ? [ids] : [] });
    expect(await save()).toMatchObject({ error: expect.stringMatching(/at least/) });
    expect(await save('1', '1')).toMatchObject({ error: expect.stringMatching(/at least/) });
    expect(await save('gone')).toMatchObject({ error: expect.stringMatching(/deleted/) });
    roles.set('server', { id: 'server', name: '@everyone', editable: true, managed: false });
    expect(await save('server')).toMatchObject({ error: expect.stringMatching(/self-assigned/) });
    roles.get('3')!.managed = true;
    expect(await save('3')).toMatchObject({ error: expect.stringMatching(/self-assigned/) });
    roles.get('2')!.editable = false;
    expect(await save('2')).toMatchObject({ error: expect.stringMatching(/can’t assign/) });
    compare.mockReturnValueOnce(0);
    expect(await save('1')).toMatchObject({ error: expect.stringMatching(/highest role/) });
    channel.permissionsFor.mockReturnValueOnce(new PermissionsBitField());
    expect(await save('1')).toMatchObject({ error: expect.stringMatching(/channel/) });
    member.permissions.remove(PermissionFlagsBits.ManageGuild);
    expect(await save('1')).toMatchObject({ error: expect.stringMatching(/Manage Server/) });
    expect(channel.send).not.toHaveBeenCalled();
    expect(await ButtonRoleModel.countDocuments()).toBe(0);
});

it('reads actual row breaks and edits the same message, retaining IDs that still toggle the correct roles', async () => {
    const { member, channel, message, existing, roles, click } = setup();
    const doc = await existing();
    expect(await loadPost(member, 'posted')).toMatchObject({ draft: original });
    expect(await savePost(member, 'another-channel', next, target)).toBe(message);
    expect(channel.send).not.toHaveBeenCalled();
    expect(channel.messages.fetch).toHaveBeenLastCalledWith({ message: 'posted', force: true });
    const payload = message.edit.mock.calls[0][0];
    expect(payload.embeds[0].toJSON().description).toBe(next.message);
    expect(payload.components[1].toJSON().components[0].custom_id).toBe(roleButtonId('2', doc.id));
    expect((await ButtonRoleModel.findById(doc.id).orFail()).roles.map((r) => r.id)).toEqual(['1', '4', '2']);
    const press = (roleId: string) => click(JSON.stringify({ roleId, _id: doc.id }));
    expect(await press('2')).toContain('added');
    expect(member.roles.add).toHaveBeenCalledWith(roles.get('2'));
    member.roles.cache.set('2', roles.get('2') as Role);
    expect(await press('2')).toContain('removed');
    expect(member.roles.remove).toHaveBeenCalledWith(roles.get('2'));
    expect(await press('3')).toMatch(/no longer available/);
    expect(member.roles.add).toHaveBeenCalledTimes(1);
});

it('answers invalid or copied buttons without granting a role', async () => {
    const { member, message, existing, click } = setup();
    const doc = await existing();
    const args = JSON.stringify({ roleId: '1', _id: doc.id });
    for (const invalid of ['{', 'null', '{}', '{"roleId":"1","_id":"bad"}']) {
        expect(await click(invalid)).toMatch(/no longer available/);
    }
    message.id = 'other';
    expect(await click(args)).toMatch(/no longer available/);
    expect(member.roles.add).not.toHaveBeenCalled();
    expect(member.roles.remove).not.toHaveBeenCalled();
});

it('answers even when Discord refuses or cannot confirm a member role change', async () => {
    const { member, guild, existing, click } = setup();
    const doc = await existing();
    const args = JSON.stringify({ roleId: '1', _id: doc.id });
    guild.roles.fetch.mockRejectedValueOnce({ code: RESTJSONErrorCodes.UnknownRole });
    expect(await click(args)).toMatch(/no longer available/);
    jest.mocked(member.roles.add)
        .mockRejectedValueOnce({ code: RESTJSONErrorCodes.MissingPermissions })
        .mockRejectedValueOnce(new Error('timeout'));
    expect(await click(args)).toMatch(/permissions/);
    expect(await click(args)).toMatch(/Check your roles/);
});

it('skips both writes if the proposed edit already matches the post', async () => {
    const { member, message, existing } = setup();
    await existing();
    const save = jest.spyOn(ButtonRoleModel.prototype, 'save');
    expect(await savePost(member, 'channel', original, target)).toBe(message);
    expect(message.edit).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
});

it('refuses edits if the post was replaced, moved, changed or is outside the admin’s view', async () => {
    const { member, channel, message, existing } = setup();
    const doc = await existing();
    const save = () => savePost(member, 'channel', next, target);
    channel.permissionsFor.mockReturnValueOnce(new PermissionsBitField());
    expect(await save()).toMatchObject({ error: expect.stringMatching(/read/) });
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    message.author.id = 'another';
    expect(await save()).toMatchObject({ error: expect.stringMatching(/safely/) });
    message.author.id = 'goose';
    message.embeds[0].description = 'New text';
    expect(await save()).toMatchObject({ error: expect.stringMatching(/changed/) });
    message.embeds[0].description = original.message;
    message.components = publicRoleButtons([['3', '2'], ['1']], doc.id, doc.roles);
    expect(await save()).toMatchObject({ error: expect.stringMatching(/changed/) });
    message.components = publicRoleButtons(original.rows, 'another', doc.roles);
    expect(await save()).toMatchObject({ error: expect.stringMatching(/safely/) });
    expect(message.edit).not.toHaveBeenCalled();
    expect((await ButtonRoleModel.findById(doc.id).orFail()).roles.map((r) => r.id)).toEqual(['1', '2', '3']);
});

it('requires membership to edit a private thread when the admin lacks Manage Threads', async () => {
    const { member, channel, existing } = setup();
    await existing();
    const fetch = jest.fn().mockRejectedValueOnce({ code: RESTJSONErrorCodes.UnknownMember }).mockResolvedValue({ id: member.id });
    Object.assign(channel, { type: ChannelType.PrivateThread, isThread: () => true, members: { fetch } });
    const { ViewChannel, SendMessagesInThreads, ReadMessageHistory } = PermissionFlagsBits;
    channel.permissionsFor.mockReturnValue(new PermissionsBitField([ViewChannel, SendMessagesInThreads, ReadMessageHistory]));
    expect(await loadPost(member, 'posted')).toMatch(/read/);
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(await loadPost(member, 'posted')).toMatchObject({ draft: original });
    expect(fetch).toHaveBeenCalledWith({ member: member.id, force: true });
});

it('keeps the original embed and skips the database write when only the layout changes', async () => {
    const { member, message, existing } = setup();
    await existing();
    const save = jest.spyOn(ButtonRoleModel.prototype, 'save');
    const draft = { ...original, rows: [['1', '3'], ['2']] };
    expect(await savePost(member, 'channel', draft, target)).toBe(message);
    expect(message.edit.mock.calls[0][0].embeds).toBeUndefined();
    expect(save).not.toHaveBeenCalled();
});

it('leaves no database record when sending fails and removes a new message if saving fails', async () => {
    const { member, channel, message } = setup();
    channel.send.mockRejectedValueOnce(new Error('missing access'));
    await expect(savePost(member, 'channel', next)).rejects.toThrow('missing access');
    jest.spyOn(ButtonRoleModel.prototype, 'save').mockRejectedValue(new Error('offline'));
    expect(await savePost(member, 'channel', next)).toMatchObject({ error: expect.stringMatching(/undid/) });
    expect(message.delete).toHaveBeenCalledTimes(1);
    message.delete.mockRejectedValueOnce(new Error('missing access'));
    expect(await savePost(member, 'channel', next)).toMatchObject({ error: expect.stringContaining(message.url) });
    expect(await ButtonRoleModel.countDocuments()).toBe(0);
});

it('keeps the previous post on Discord or database failure', async () => {
    const { member, message, existing } = setup();
    const doc = await existing();
    message.edit.mockRejectedValueOnce(new Error('missing access'));
    await expect(savePost(member, 'channel', next, target)).rejects.toThrow('missing access');
    jest.spyOn(ButtonRoleModel.prototype, 'save').mockRejectedValueOnce(new Error('offline'));
    expect(await savePost(member, 'channel', next, target)).toMatchObject({ error: expect.stringMatching(/undid/) });
    expect(message.edit).toHaveBeenLastCalledWith({ embeds: message.embeds, components: message.components });
    expect((await ButtonRoleModel.findById(doc.id).orFail()).roles.map((r) => r.id)).toEqual(['1', '2', '3']);
});

it.each(['rename', 'delete'] as const)('continues after missing and inaccessible posts on role %s', async (action) => {
    const { guild, channel, message, existing } = setup();
    await ButtonRoleModel.create({ ...stored, messageId: 'missing' });
    await ButtonRoleModel.create({ ...stored, messageId: 'denied' });
    const doc = await existing();
    channel.messages.fetch.mockImplementation(({ message: id }) => {
        if (id === 'missing') return Promise.reject({ code: RESTJSONErrorCodes.UnknownMessage });
        if (id === 'denied') return Promise.reject({ code: RESTJSONErrorCodes.MissingAccess });
        return Promise.resolve(message);
    });
    const name = action === 'rename' ? 'X'.repeat(100) : null;
    await refreshRolePosts({ id: '3', guild, name } as unknown as Role, action);
    expect(await ButtonRoleModel.findOne({ messageId: 'missing' })).toBeNull();
    expect(await ButtonRoleModel.findOne({ messageId: 'denied' })).not.toBeNull();
    const fresh = await ButtonRoleModel.findById(doc.id).orFail();
    expect(message.edit).toHaveBeenCalledTimes(1);
    const rows = message.edit.mock.calls[0][0].components;
    if (name) {
        expect(rows[0].toJSON().components[0]).toMatchObject({ label: 'X'.repeat(79) + '…', custom_id: roleButtonId('3', doc.id) });
        expect(fresh.roles.find((r) => r.id === '3')?.name).toBe(name);
    } else {
        expect(rows).toHaveLength(1);
        expect(rows[0].toJSON()).toEqual(message.components[1].toJSON());
        expect(fresh.roles.map((r) => r.id)).toEqual(['1', '2']);
    }
});
