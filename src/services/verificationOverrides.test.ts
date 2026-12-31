import type { ChatInputCommandInteraction, CommandInteractionOptionResolver, Guild, User } from 'discord.js';
import { PermissionsBitField } from 'discord.js';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { GuildConfigCache } from '#util/guildConfigCache';
import { AdminConfigCache } from '#util/adminConfigCache';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import { GlobalOverride } from '#commands/chat/owner/globaloverride';
import { handleDeleteOverride } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideDelete';
import { handleListOverrides } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideList';
import { handleViewOverride } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideView';
import VerificationOverrideModel, { OverrideScope } from '#models/verificationOverride.model';
import type Client from '#src/Client';
import * as roles from './roleAssignmentService';
import { createOverrides, deleteOverride, findActiveOverride } from './verificationOverrides';

jest.mock('#util/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('#util/modlog', () => ({ Modlog: { logUserAction: jest.fn().mockResolvedValue(undefined) } }));

const global = { scope: OverrideScope.GLOBAL } as const;
const server = { scope: OverrideScope.GUILD, guildId: 'guild' } as const;
const guild = { id: server.guildId, roles: { cache: new Map() }, members: { cache: new Map() } } as unknown as Guild;
const admin = {
    inCachedGuild: () => true,
    guild,
    member: { permissions: new PermissionsBitField(VERIFICATION_ADMIN_PERMISSIONS) },
    memberPermissions: new PermissionsBitField(VERIFICATION_ADMIN_PERMISSIONS),
};
const values = { department: 'SE', entranceYear: 2023 };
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
    await VerificationOverrideModel.deleteMany({});
    jest.spyOn(GuildConfigCache, 'fetchConfig').mockResolvedValue({
        guildId: server.guildId,
        enableVerification: true,
        enablePins: false,
        enableModlog: false,
        prefix: '$',
    });
    jest.spyOn(AdminConfigCache, 'getConfig').mockResolvedValue('false');
});
afterEach(() => {
    jest.restoreAllMocks();
});

it.each([server, global])('allows one active override per member in $scope even with overlapping confirmations', async (target) => {
    const results = await Promise.all([
        createOverrides(target, ['1', '1'], 'first', values),
        createOverrides(target, ['1', '2'], 'second', values),
    ]);
    expect(results).toEqual([true, false]);
    expect(await createOverrides(target, ['1'], 'third', values)).toBe(false);
    expect(await VerificationOverrideModel.countDocuments()).toBe(1);
    const override = await findActiveOverride(target, '1');
    expect(override).toMatchObject({ createdBy: 'first', department: 'SE', o365CreatedDate: new Date('2023-06-01') });
    expect(await deleteOverride(override!, 'first')).toBe(true);
    expect(await deleteOverride(override!, 'second')).toBe(false);
    expect(await createOverrides(target, ['1'], 'third', values)).toBe(true);
    expect((await findActiveOverride(target, '1'))?.createdBy).toBe('third');
});

it('keeps independent guilds and global overrides separate', async () => {
    const targets = [global, server, { ...server, guildId: 'other' }];
    expect(await Promise.all(targets.map((t) => createOverrides(t, ['1'], 'admin', values)))).toEqual([true, true, true]);
    expect(await VerificationOverrideModel.countDocuments()).toBe(3);
});

async function openList() {
    const collector = { on: jest.fn(), stop: jest.fn() };
    const message = { createMessageComponentCollector: jest.fn().mockReturnValue(collector) };
    const editReply = jest.fn().mockResolvedValue(message);
    const interaction = { user: { id: 'admin' }, editReply } as unknown as ChatInputCommandInteraction;
    await handleListOverrides(interaction, guild);

    const onClick = collector.on.mock.calls[0][1];
    const page = (customId: string) => onClick({ ...admin, isButton: () => true, customId, deferUpdate: jest.fn() });
    return { collector, message, editReply, onClick, page };
}

it('lists the newest override per member and wraps both ways with one collector', async () => {
    await createOverrides(server, ['1', '2', '3', '4', '5', '6'], 'admin', values);
    await VerificationOverrideModel.create({
        ...server,
        discordId: '1',
        department: 'Older',
        createdBy: 'admin',
        createdAt: new Date('2020-01-01'),
    });
    await createOverrides(global, ['7'], 'owner', values);
    const { collector, message, editReply, onClick, page } = await openList();
    const first = editReply.mock.calls[0][0];
    expect(first.embeds[0].toJSON().title).toContain('(6 total)');
    expect(first.embeds[0].toJSON().footer.text).toBe('Page 1 of 2');
    await page('verifyoverrideListPrev');
    const last = editReply.mock.calls[1][0];
    expect(last.embeds[0].toJSON().footer.text).toBe('Page 2 of 2');
    const options = [first, last].flatMap((page) => page.components[0].toJSON().components[0].options);
    expect(options.map((option) => option.value).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(options.every((option) => option.description === '2023 | SE')).toBe(true);
    await page('verifyoverrideListNext');
    expect(editReply.mock.calls[2][0].embeds[0].toJSON()).toEqual(first.embeds[0].toJSON());
    const current = await findActiveOverride(server, '1');
    await deleteOverride(current!, 'another-admin');
    await page('verifyoverrideListNext');
    const refreshed = editReply.mock.calls[3][0];
    // Removing the newest override exposes the older active one for this member.
    expect(refreshed.components[0].toJSON().components[0].options).toEqual([
        expect.objectContaining({ value: '1', description: 'Unchanged | Older' }),
    ]);
    expect(message.createMessageComponentCollector).toHaveBeenCalledTimes(1);
    const { filter } = message.createMessageComponentCollector.mock.calls[0][0];
    expect(filter({ user: { id: 'other' } })).toBe(false);
    const update = jest.fn();
    await onClick({ ...admin, member: null, isButton: () => true, customId: 'verifyoverrideListNext', update });
    expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('Manage Roles'), components: [], embeds: [] })
    );
    expect(collector.stop).toHaveBeenCalled();
    await collector.on.mock.calls[1][1]();
    expect(editReply).toHaveBeenLastCalledWith({ components: [] });
});

it.each([1, 6])('refreshes the list after deleting the only member on the last page of %i overrides', async (count) => {
    await createOverrides(
        server,
        Array.from({ length: count }, (_, i) => String(i + 1)),
        'admin',
        values
    );
    jest.spyOn(roles, 'previewGuildRoles').mockResolvedValue({ success: false, error: 'not-a-member' });
    const { editReply, onClick, page, collector } = await openList();
    if (count > 1) await page('verifyoverrideListNext');
    const last = editReply.mock.calls.at(-1)![0];
    const id = last.components[0].toJSON().components[0].options[0].value;
    const target = { id, displayName: 'Maya', displayAvatarURL: () => 'https://example.com/avatar.png' };
    const detail = jest.fn();
    const action = { ...admin, user: { id: 'admin' }, editReply: detail, deferUpdate: jest.fn() };
    const awaitMessageComponent = jest
        .fn()
        .mockResolvedValueOnce({ ...action, customId: 'verifyoverrideViewDelete' })
        .mockResolvedValueOnce({ ...action, customId: 'verifyoverrideDeleteConfirm' });
    detail.mockResolvedValue({ awaitMessageComponent });
    await onClick({
        ...action,
        isButton: () => false,
        isStringSelectMenu: () => true,
        customId: 'verifyoverrideListSelect',
        values: [id],
        deferReply: jest.fn(),
        client: { users: { fetch: jest.fn().mockResolvedValue(target) } },
    });

    expect(await findActiveOverride(server, id)).toBeNull();
    const refreshed = editReply.mock.calls.at(-1)![0];
    if (count === 1) {
        expect(refreshed).toMatchObject({ content: expect.stringContaining('No server overrides'), components: [], embeds: [] });
        expect(collector.stop).toHaveBeenCalled();
    } else {
        const embed = refreshed.embeds[0].toJSON();
        expect(embed.footer.text).toBe('Page 1 of 1');
        expect(embed.title).toContain('5 total');
        expect(embed.description).not.toContain('<@' + id + '>');
        expect(refreshed.components).toHaveLength(1);
    }
});

it('checks again when an owner confirms an old global creation prompt', async () => {
    const choice = { customId: 'globaloverrideConfirm', deferUpdate: jest.fn() };
    const message = {
        awaitMessageComponent: jest.fn(async () => {
            await createOverrides(global, ['1'], 'second', values);
            return choice;
        }),
    };
    const editReply = jest.fn().mockResolvedValue(message);
    const interaction = { user: { id: 'owner' }, deferReply: jest.fn(), editReply } as unknown as ChatInputCommandInteraction;
    const options = {
        getSubcommand: () => 'create',
        getString: (key: string) => (key === 'user' ? '1' : 'CS'),
        getNumber: () => 2023,
    } as unknown as CommandInteractionOptionResolver;
    await new GlobalOverride({} as Client).execute(interaction, options);
    expect(await VerificationOverrideModel.countDocuments()).toBe(1);
    expect(editReply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('already exists'), components: [] })
    );
});

it('reviews the current server override when another moderator replaced it after opening the details', async () => {
    await createOverrides(server, ['1'], 'admin', values);
    await createOverrides(global, ['1'], 'owner', { department: 'Private global department' });
    jest.spyOn(roles, 'previewGuildRoles').mockResolvedValue({ success: false, error: 'not-a-member' });
    const target = { id: '1', displayName: 'Maya', displayAvatarURL: () => 'https://example.com/avatar.png' } as User;
    const user = { id: 'moderator' };
    const cancel = { ...admin, user, customId: 'verifyoverrideCancel', update: jest.fn() };
    const review = {
        ...admin,
        user,
        customId: 'verifyoverrideViewDelete',
        deferUpdate: jest.fn(),
        editReply: jest.fn().mockResolvedValue({ awaitMessageComponent: jest.fn().mockResolvedValue(cancel) }),
    };
    const message = {
        awaitMessageComponent: jest.fn(async () => {
            const active = await findActiveOverride(server, '1');
            await deleteOverride(active!, 'second');
            await createOverrides(server, ['1'], 'second', { department: 'CS' });
            return review;
        }),
    };
    const editReply = jest.fn().mockResolvedValue(message);
    await handleViewOverride({ user, editReply } as unknown as ChatInputCommandInteraction, target, guild);
    const view = editReply.mock.calls[0][0].embeds[0].toJSON();
    expect(view.description).toContain('`SE`');
    expect(JSON.stringify(view)).not.toContain('Private global department');
    const current = review.editReply.mock.calls[0][0].embeds[0].toJSON();
    expect(current.fields[0].value).toContain('`CS`');
    expect(cancel.update).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('cancelled') }));
    expect((await findActiveOverride(server, '1'))?.department).toBe('CS');
});

async function confirmDeletion(permissions = admin.member.permissions, retry = false) {
    const choice = {
        ...admin,
        customId: 'verifyoverrideDeleteConfirm',
        user: { id: 'admin' },
        member: { permissions },
        update: jest.fn(),
        deferUpdate: jest.fn(),
        editReply: jest.fn(),
    };
    const message = { awaitMessageComponent: jest.fn().mockResolvedValueOnce(choice) };
    if (retry) {
        message.awaitMessageComponent.mockResolvedValueOnce({ ...choice, customId: 'verifyoverrideReview' }).mockResolvedValueOnce(choice);
    } else {
        message.awaitMessageComponent.mockResolvedValueOnce({ ...choice, customId: 'verifyoverrideCancel' });
    }
    choice.editReply.mockResolvedValue(message);
    const interaction = {
        user: choice.user,
        deferred: true,
        editReply: jest.fn().mockResolvedValue(message),
    } as unknown as ChatInputCommandInteraction;
    const user = { id: '1', displayAvatarURL: () => 'https://example.com/avatar.png' } as unknown as User;
    await handleDeleteOverride(interaction, user, guild);
    return { choice, message, preview: (interaction.editReply as jest.Mock).mock.calls[0][0] };
}

it('keeps an override when the moderator loses server permissions before confirming deletion', async () => {
    await createOverrides(server, ['1'], 'admin', values);
    jest.spyOn(roles, 'previewGuildRoles').mockResolvedValue({ success: false, error: 'not-a-member' });
    const { choice } = await confirmDeletion(new PermissionsBitField(PermissionsBitField.Flags.ManageGuild));
    expect(choice.update).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Manage Roles') }));
    expect(await findActiveOverride(server, '1')).not.toBeNull();
});

it.each([16, 50])('discloses all %i roles before a deletion and clears any file afterwards', async (count) => {
    await createOverrides(server, ['1'], 'admin', values);
    const remove = Array.from({ length: count }, (_, i) => `10000000000000000${100 + i}`);
    const plan = { selection: { kind: 'unverified' } as const, desired: [], add: [], remove };
    jest.spyOn(roles, 'previewGuildRoles').mockResolvedValue({ success: true, value: plan });
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({ success: true, value: { ...plan, nicknameChanged: false } });
    const { choice, preview } = await confirmDeletion();
    const changes = preview.embeds[0].toJSON().fields[1].value;
    if (count === 16) {
        expect(changes).toContain(`<@&${remove[15]}>`);
        expect(preview.files).toBeUndefined();
    } else {
        expect(changes).toContain('attached file');
        const details = preview.files[0].attachment.toString();
        expect(details).toContain(remove[49]);
        expect(details.match(/Role \(/g)).toHaveLength(count);
    }
    expect(choice.editReply).toHaveBeenCalledWith(expect.objectContaining({ attachments: [] }));
});

it.each([true, false])('rechecks a deletion preview before revoking roles (changed = %s)', async (changed) => {
    await createOverrides(server, ['1'], 'admin', values);
    const plan = { selection: { kind: 'unverified' } as const, desired: [], add: [], remove: ['SE'] };
    const after = changed ? { ...plan, remove: ['SE', 'CS'] } : plan;
    jest.spyOn(roles, 'previewGuildRoles')
        .mockResolvedValueOnce({ success: true, value: plan })
        .mockResolvedValueOnce({ success: true, value: after });
    const sync = jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({ success: true, value: { ...after, nicknameChanged: false } });
    const { choice } = await confirmDeletion();
    expect(Boolean(await findActiveOverride(server, '1'))).toBe(changed);
    expect(sync).toHaveBeenCalledTimes(changed ? 0 : 1);
    if (changed) {
        expect(choice.update).toHaveBeenCalledWith(
            expect.objectContaining({ content: expect.stringContaining('cancelled'), components: [] })
        );
    } else {
        expect(sync).toHaveBeenCalledWith(guild, '1', { kind: 'delete-override', approved: plan });
        expect(choice.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ components: [] }));
    }
});

it('deletes only after a new review and confirmation if expected roles changed', async () => {
    await createOverrides(server, ['1'], 'admin', values);
    const plan = { selection: { kind: 'unverified' } as const, desired: [], add: [], remove: ['SE'] };
    const changed = { ...plan, remove: ['SE', 'CS'] };
    jest.spyOn(roles, 'previewGuildRoles')
        .mockResolvedValueOnce({ success: true, value: plan })
        .mockResolvedValue({ success: true, value: changed });
    const sync = jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({ success: true, value: { ...changed, nicknameChanged: false } });
    const { choice, message } = await confirmDeletion(admin.member.permissions, true);
    expect(message.awaitMessageComponent).toHaveBeenCalledTimes(3);
    expect(choice.editReply.mock.calls[0][0].components[0].toJSON().components[0].label).toBe('Review again');
    const refreshed = choice.editReply.mock.calls[1][0];
    expect(refreshed.content).toBeNull();
    expect(refreshed.embeds[0].toJSON().fields[1].value).toContain('<@&CS>');
    expect(sync).toHaveBeenCalledWith(guild, '1', { kind: 'delete-override', approved: changed });
    expect(await findActiveOverride(server, '1')).toBeNull();
});

it('asks the moderator to check access manually if the last override is gone and Discord rejects a removal', async () => {
    await createOverrides(server, ['1'], 'admin', values);
    jest.spyOn(roles, 'previewGuildRoles').mockResolvedValue({
        success: true,
        value: { selection: { kind: 'unverified' }, desired: [], add: [], remove: ['SE'] },
    });
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({ success: false, error: 'update-failed', action: 'remove', roleId: 'SE' });

    const { choice } = await confirmDeletion();
    expect(await findActiveOverride(server, '1')).toBeNull();
    const result = choice.editReply.mock.calls[0][0].embeds[0].toJSON();
    expect(result.title).toBe('Override deleted');
    expect(result.fields[1].value).toContain('remove <@&SE>');
    expect(result.fields[1].value).toContain('manually');
    expect(result.fields[1].value).not.toMatch(/try again|verifyall/i);
});

it.each(['lookup-failed', 'not-a-member'] as const)('never applies unpreviewed role changes after %s', async (error) => {
    await createOverrides(server, ['1'], 'admin', values);
    jest.spyOn(roles, 'previewGuildRoles').mockResolvedValue({ success: false, error });
    const sync = jest.spyOn(roles, 'assignGuildRoles');
    const { message } = await confirmDeletion();
    expect(sync).not.toHaveBeenCalled();
    expect(Boolean(await findActiveOverride(server, '1'))).toBe(error === 'lookup-failed');
    expect(message.awaitMessageComponent).toHaveBeenCalledTimes(error === 'lookup-failed' ? 0 : 1);
});
