import { registry } from '#src/observability/metrics';
import { readMetric } from '#src/observability/__tests__/readMetric';
import { Guild, type GuildMember, RESTJSONErrorCodes, type Role } from 'discord.js';
import { GuildMemberAddEventHandler } from '#src/events/guildMemberAddEventHandler';
import { RoleUpdateEventHandler } from '#src/events/roleUpdateEventHandler';
import { RoleDeleteEventHandler } from '#src/events/roleDeleteEventHandler';
import { serializeVerificationRules } from '#util/verificationRules';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import GuildConfigModel from '#models/guildConfig.model';
import UserModel from '#models/user.model';
import BanModel from '#models/ban.model';
import VerificationOverrideModel, { OverrideScope } from '#models/verificationOverride.model';
import type Client from '#src/Client';
import { GuildConfigCache } from '#util/guildConfigCache';
import { Modlog } from '#util/modlog';
import { assignAllRoles, assignGuildRoles, assignmentStatus, previewBulkRoles, previewGuildRoles } from './roleAssignmentService';
import * as imports from './customImports';
import { verifiedProfile } from './verificationIdentity';
import { createOverrides, deleteOverride, findActiveOverride } from './verificationOverrides';

jest.mock('#util/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

const guildId = 'test-guild';
const discordId = 'student';
const profile = { discordId, verified: true, department: 'SE', uwid: 'student01', o365CreatedDate: new Date('2023-06-01') };
const role = (id: string) => ({ id, name: id });
const verificationRules = {
    baseYear: 2023,
    rules: ['SE', 'CS'].map((department) => ({
        department,
        yearMatch: 'equal',
        matchType: 'exact',
        roles: [role('verified'), role(department)],
    })),
    unverified: { roles: [role('waiting')] },
};

function discord(...ids: string[]) {
    const current = new Map(ids.map((id) => [id, role(id)]));
    const add = jest.fn((id: string) => Promise.resolve(current.set(id, role(id))));
    const remove = jest.fn((id: string) => Promise.resolve(current.delete(id)));
    const member = {
        user: { id: discordId, bot: false },
        roles: { cache: current, add, remove },
        id: discordId,
        manageable: true,
        nickname: '',
        setNickname: jest.fn().mockResolvedValue(undefined),
    };
    const roles = new Map(['waiting', 'verified', 'SE', 'CS', 'manual'].map((id) => [id, { ...role(id), editable: true }]));
    const guild = {
        id: guildId,
        name: 'CS Club',
        roles: { cache: roles },
        members: { fetch: jest.fn().mockResolvedValue(member), me: { permissions: { has: () => true } } },
    };
    Object.assign(member, { guild });
    return { guild: guild as unknown as Guild, member, current, add, remove, roles, fetch: guild.members.fetch };
}

const guildOverride = { guildId, discordId, createdBy: 'admin', scope: OverrideScope.GUILD };
const globalOverride = { ...guildOverride, guildId: 'GLOBAL', scope: OverrideScope.GLOBAL, createdBy: 'owner' };

describe('verification adapter', () => {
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
        registry.resetMetrics();
        await Promise.all([
            GuildConfigModel.deleteMany({}),
            UserModel.deleteMany({}),
            BanModel.deleteMany({}),
            VerificationOverrideModel.deleteMany({}),
        ]);
        await GuildConfigModel.create({ guildId, enableVerification: true, verificationRules });
    });
    afterEach(() => jest.restoreAllMocks());

    it('previews the same changes it executes, preserving manual roles outside verification', async () => {
        const { guild, current, add, remove } = discord('manual', 'CS', 'waiting');
        await UserModel.create(profile);
        const preview = await previewGuildRoles(guild, discordId);
        expect(preview).toMatchObject({ success: true, value: { desired: ['verified', 'SE'], remove: ['CS', 'waiting'] } });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(await readMetric('role_assignments_total', { result: 'changed' })).toBe(0);

        const result = await assignGuildRoles(guild, discordId);
        expect(result).toMatchObject(preview);
        expect([...current.keys()]).toEqual(['manual', 'verified', 'SE']);
        expect(assignmentStatus(result)).toBe('changed');
        const again = await assignGuildRoles(guild, discordId);
        expect(assignmentStatus(again)).toBe('unchanged');
        expect(again).toMatchObject({ value: { desired: ['verified', 'SE'], add: [], remove: [] } });
        expect(add).toHaveBeenCalledTimes(2);
        expect(remove).toHaveBeenCalledTimes(2);
    });

    it('limits a server override and its revocation to that server for the same member', async () => {
        const local = discord('waiting');
        const other = discord('waiting');
        Object.assign(other.guild, { id: 'other' });
        await GuildConfigModel.create({ guildId: other.guild.id, enableVerification: true, verificationRules });
        const server = { scope: OverrideScope.GUILD, guildId } as const;
        const values = { department: 'SE', entranceYear: 2023 };
        const preview = await previewGuildRoles(local.guild, discordId, { kind: 'create', values });
        expect(preview).toMatchObject({ success: true, value: { add: ['verified', 'SE'], remove: ['waiting'] } });
        expect(await createOverrides(server, [discordId], 'admin', values)).toBe(true);
        if (!preview.success) throw Error(preview.error);
        expect(await assignGuildRoles(local.guild, discordId, { kind: 'create-override', approved: preview.value })).toMatchObject(preview);
        expect([...local.current.keys()]).toEqual(['verified', 'SE']);
        expect(await assignGuildRoles(other.guild, discordId)).toMatchObject({ success: true, value: { desired: ['waiting'] } });
        const saved = await findActiveOverride(server, discordId);
        const revoke = await previewGuildRoles(local.guild, discordId, { kind: 'delete', id: saved!.id });
        if (!revoke.success) throw Error(revoke.error);
        expect(await deleteOverride(saved!, 'admin')).toBe(true);
        expect(await assignGuildRoles(local.guild, discordId, { kind: 'delete-override', approved: revoke.value })).toMatchObject({
            success: true,
            value: { desired: ['waiting'], remove: ['verified', 'SE'] },
        });
        expect([...local.current.keys()]).toEqual(['waiting']);
        expect(other.add).not.toHaveBeenCalled();
        expect(other.remove).not.toHaveBeenCalled();
    });

    it('skips role writes when the saved override would grant a different role than the preview', async () => {
        const { guild, add, remove } = discord('waiting');
        const values = { department: 'SE', entranceYear: 2023 };
        const preview = await previewGuildRoles(guild, discordId, { kind: 'create', values });
        if (!preview.success) throw Error(preview.error);
        await createOverrides({ scope: OverrideScope.GUILD, guildId }, [discordId], 'admin', values);
        const config = await GuildConfigModel.findOne({ guildId }).orFail();
        config.verificationRules!.rules[0].roles = [role('CS')];
        await config.save();

        const result = await assignGuildRoles(guild, discordId, { kind: 'create-override', approved: preview.value });
        expect(result).toEqual({ success: false, error: 'plan-changed' });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('revokes only removals shared by both plans if a profile changes after deletion', async () => {
        const { guild, add, remove, current } = discord('manual', 'verified', 'SE');
        const saved = await VerificationOverrideModel.create({
            ...guildOverride,
            department: 'SE',
            o365CreatedDate: profile.o365CreatedDate,
        });
        const preview = await previewGuildRoles(guild, discordId, { kind: 'delete', id: saved.id });
        if (!preview.success) throw Error(preview.error);
        expect(preview.value).toMatchObject({ remove: ['verified', 'SE'], add: ['waiting'] });
        await deleteOverride(saved, 'admin');
        await UserModel.create({ ...profile, department: 'CS' });
        current.set('waiting', role('waiting'));

        const result = await assignGuildRoles(guild, discordId, { kind: 'delete-override', approved: preview.value });
        expect(result).toEqual({ success: false, error: 'plan-changed' });
        expect(add).not.toHaveBeenCalled();
        expect(remove).toHaveBeenCalledTimes(1);
        expect([...current.keys()]).toEqual(['manual', 'verified', 'waiting']);
    });

    it('previews complementary overrides and revokes stale roles after a partial override is deleted', async () => {
        const { guild, current } = discord('waiting');
        await VerificationOverrideModel.create({ ...globalOverride, o365CreatedDate: profile.o365CreatedDate });
        const preview = await previewGuildRoles(guild, discordId, { kind: 'create', values: { department: 'CS' } });
        expect(preview).toMatchObject({ success: true, value: { desired: ['verified', 'CS'], remove: ['waiting'] } });
        const saved = await VerificationOverrideModel.create({ ...guildOverride, department: 'CS' });
        expect(await assignGuildRoles(guild, discordId)).toMatchObject(preview);
        const afterDeletion = await previewGuildRoles(guild, discordId, { kind: 'delete', id: saved.id });
        expect(afterDeletion).toMatchObject({ value: { desired: ['waiting'], remove: ['verified', 'CS'] } });
        await saved.updateOne({ deleted: new Date() });
        expect(await assignGuildRoles(guild, discordId)).toMatchObject(afterDeletion);
        expect([...current.keys()]).toEqual(['waiting']);
    });

    it('applies the newest active guild override before a newer global override and hides its source', async () => {
        const { guild } = discord();
        const log = jest.spyOn(Modlog, 'logUserAction').mockResolvedValue(undefined);
        await VerificationOverrideModel.create([
            { ...guildOverride, department: 'SE', createdAt: new Date(1000) },
            { ...guildOverride, department: 'CS', createdAt: new Date(2000) },
            { ...guildOverride, department: 'SE', createdAt: new Date(3000), deleted: new Date() },
            { ...globalOverride, department: 'SE', o365CreatedDate: profile.o365CreatedDate, createdAt: new Date(4000) },
        ]);
        const result = await assignGuildRoles(guild, discordId);
        expect(result).toMatchObject({ value: { desired: ['verified', 'CS'] } });
        expect(log.mock.calls[0][2]).toContain('<@admin>');
        expect(log.mock.calls[0][2]).not.toContain('owner');
    });

    it('applies an imported year during both preview and execution of a department override', async () => {
        const { guild } = discord('SE');
        await UserModel.create({ ...profile, o365CreatedDate: new Date('2021-06-01') });
        jest.spyOn(imports, 'lookupCustomImport').mockReturnValue({ departments: ['SE'], entranceYear: 2023 });
        const preview = await previewGuildRoles(guild, discordId, { kind: 'create', values: { department: 'CS' } });
        await VerificationOverrideModel.create({ ...guildOverride, department: 'CS' });
        expect(preview).toMatchObject({ value: { desired: ['verified', 'CS'] } });
        expect(await assignGuildRoles(guild, discordId)).toMatchObject(preview);
    });

    it('adds missing unverified roles once during a bulk sync, including with a partial override', async () => {
        const { guild, member, current, add, remove } = discord(guildId);
        await VerificationOverrideModel.create({ ...guildOverride, department: 'SE' });
        const revision = (await GuildConfigCache.fetchConfig(guild.id)).updatedAt?.getTime();
        const request = { kind: 'bulk', revision, cleanup: [] } as const;
        const result = await assignGuildRoles(guild, discordId, request);
        expect(result).toMatchObject({ success: true, value: { selection: { kind: 'unverified' }, add: ['waiting'], remove: [] } });
        expect(assignmentStatus(result)).toBe('changed');
        expect([...current.keys()]).toEqual([guildId, 'waiting']);
        expect(assignmentStatus(await assignGuildRoles(guild, discordId, request))).toBe('unchanged');
        expect(add).toHaveBeenCalledTimes(1);
        expect(remove).not.toHaveBeenCalled();
        expect(member.setNickname).not.toHaveBeenCalled();
    });

    it('does not give unverified roles to banned members or members with an incomplete linked profile', async () => {
        const { guild, add, remove } = discord();
        const revision = (await GuildConfigCache.fetchConfig(guild.id)).updatedAt?.getTime();
        const request = { kind: 'bulk', revision, cleanup: [] } as const;
        const ban = await BanModel.create({ userId: discordId, guildId, uwid: profile.uwid, bannedBy: 'admin' });
        expect(assignmentStatus(await assignGuildRoles(guild, discordId, request))).toBe('blocked');
        await ban.deleteOne();
        await UserModel.create({ ...profile, department: undefined });
        expect(await assignGuildRoles(guild, discordId, request)).toMatchObject({ success: false, error: 'incomplete-profile' });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it.each([false, true])('keeps manual and released roles when adding unverified roles in bulk (cleanup = %s)', async (clean) => {
        const { guild, add, remove, current } = discord('verified', 'SE', 'manual');
        const revision = (await GuildConfigCache.fetchConfig(guild.id)).updatedAt?.getTime();
        const result = await assignGuildRoles(guild, discordId, { kind: 'bulk', revision, cleanup: clean ? [role('manual')] : [] });
        expect(result).toMatchObject({ success: true, value: { add: ['waiting'], remove: [] } });
        expect([...current.keys()]).toEqual(['verified', 'SE', 'manual', 'waiting']);
        expect(add).toHaveBeenCalledTimes(1);
        expect(remove).not.toHaveBeenCalled();
    });

    it('grants unverified roles on join and removes them on sign-in even without a verified rule', async () => {
        const config = await GuildConfigModel.findOne({ guildId }).orFail();
        config.verificationRules = { baseYear: -1, rules: [], unverified: verificationRules.unverified };
        await config.save();
        const { guild, member, current, remove } = discord('manual');
        const send = jest.fn().mockResolvedValue(undefined);
        const joining = Object.assign(member, { send }) as unknown as GuildMember;
        await new GuildMemberAddEventHandler({} as Client).execute(joining);
        expect([...current.keys()]).toEqual(['manual', 'waiting']);
        expect(send).not.toHaveBeenCalled();

        await UserModel.create(profile);
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        const onResult = jest.fn();
        expect(await assignAllRoles(client, discordId, { onResult })).toMatchObject({ changed: 1, noMatch: 0 });
        expect(onResult).toHaveBeenCalledWith(guildId, { name: 'CS Club', roles: [] });
        expect([...current.keys()]).toEqual(['manual']);
        await new GuildMemberAddEventHandler(client).execute(joining);
        expect(send.mock.calls[0][0].embeds[0].toJSON().description).toContain('verified in this server');
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it('exports a renamed unverified role and stops writes when the role is deleted', async () => {
        const { guild, roles, add, remove } = discord('manual');
        const original = { ...roles.get('waiting'), guild } as Role;
        const renamed = { ...original, name: 'Newcomer' } as Role;
        const log = jest.spyOn(Modlog, 'logInfoMessage').mockResolvedValue(undefined);
        await new RoleUpdateEventHandler({} as Client).updateVerificationRules(original, renamed);
        const saved = await GuildConfigCache.fetchConfig(guild.id, true);
        expect(JSON.parse(serializeVerificationRules(saved.verificationRules)).unverified.roles).toEqual(['Newcomer']);

        roles.delete('waiting');
        await new RoleDeleteEventHandler({} as Client).checkVerificationRules(renamed);
        expect(log.mock.calls.at(-1)?.[2]).toContain('Newcomer');
        expect(await assignGuildRoles(guild, discordId)).toMatchObject({
            success: false,
            error: 'unmanageable-roles',
            missing: [{ id: 'waiting', name: 'Newcomer' }],
        });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('includes members who qualify by override alone in a bulk run', async () => {
        const { guild, current } = discord('waiting');
        const revision = (await GuildConfigCache.fetchConfig(guild.id)).updatedAt?.getTime();
        await VerificationOverrideModel.create({ ...guildOverride, department: 'SE', o365CreatedDate: profile.o365CreatedDate });
        await assignGuildRoles(guild, discordId, { kind: 'bulk', revision, cleanup: [] });
        expect([...current.keys()]).toEqual(['verified', 'SE']);
    });

    it.each([
        ['767143197813112833', '865768247366385664'],
        ['798546372038098984', '800477641978806334'],
    ])('only removes the legacy Unverified role after eligibility in %s', async (server, legacy) => {
        const { guild, roles, current, add, remove } = discord(legacy, 'manual');
        Object.assign(guild, { id: server });
        roles.set(legacy, { ...role(legacy), editable: true });
        await GuildConfigModel.create({ guildId: server, enableVerification: true, verificationRules });
        await assignGuildRoles(guild, discordId);
        expect(remove).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalledWith(legacy, expect.anything());
        await UserModel.create(profile);
        const preview = await previewGuildRoles(guild, discordId);
        expect(preview).toMatchObject({ success: true, value: { remove: [legacy, 'waiting'] } });
        expect(await assignGuildRoles(guild, discordId)).toMatchObject(preview);
        expect([...current.keys()]).toEqual(['manual', 'verified', 'SE']);
        roles.delete(legacy);
        expect((await assignGuildRoles(guild, discordId)).success).toBe(true);
    });

    it('applies cleanup only to explicitly supplied roles for a single sync', async () => {
        const { guild, current } = discord('manual');
        await UserModel.create(profile);
        await assignGuildRoles(guild, discordId);
        expect(current.has('manual')).toBe(true);
        const revision = (await GuildConfigCache.fetchConfig(guild.id)).updatedAt?.getTime();
        await assignGuildRoles(guild, discordId, { kind: 'bulk', revision, cleanup: [role('manual')] });
        expect(current.has('manual')).toBe(false);
        current.set('manual', role('manual'));
        await assignGuildRoles(guild, discordId);
        expect(current.has('manual')).toBe(true);
    });

    it('keeps existing roles for disabled, unconfigured and unmanageable rulesets, including unverified-only settings', async () => {
        const { guild, add, remove, roles } = discord('SE');
        const config = await GuildConfigCache.fetchOrCreate(guildId);
        config.enableVerification = false;
        await config.save();
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'disabled' });
        config.enableVerification = true;
        config.verificationRules = { rules: [], baseYear: -1 };
        await config.save();
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'no-rules' });
        config.verificationRules.unverified = verificationRules.unverified;
        await config.save();
        roles.delete('waiting');
        expect(await assignGuildRoles(guild, discordId)).toEqual({
            success: false,
            error: 'unmanageable-roles',
            missing: [role('waiting')],
            restricted: [],
        });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('names inaccessible and missing roles in the preview and moderation log', async () => {
        const { guild, roles, remove, add } = discord('CS');
        await UserModel.create(profile);
        roles.get('SE')!.editable = false;
        roles.delete('verified');
        const log = jest.spyOn(Modlog, 'logInfoMessage').mockResolvedValue(undefined);
        const result = await previewGuildRoles(guild, discordId);
        expect(result).toEqual({ success: false, error: 'unmanageable-roles', missing: [role('verified')], restricted: ['SE'] });
        expect(await assignGuildRoles(guild, discordId)).toEqual(result);
        expect(log.mock.calls[0][2]).toContain('<@&SE>');
        expect(log.mock.calls[0][2]).toContain('`verified` (verified)');
        expect(remove).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
    });

    it('leaves roles alone when requesting a sign-in link, even when the rules are broken', async () => {
        const { guild, add, remove, roles } = discord('verified');
        for (const editable of [true, false]) {
            roles.get('SE')!.editable = editable;
            expect(await assignGuildRoles(guild, discordId, { kind: 'verify' })).toEqual({ success: false, error: 'incomplete-profile' });
        }
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(await readMetric('role_assignments_total', { result: 'failed' })).toBe(0);
    });

    it('syncs a complete override without requiring sign-in when the user requests verification', async () => {
        const { guild } = discord('waiting');
        await VerificationOverrideModel.create({ ...guildOverride, department: 'SE', o365CreatedDate: profile.o365CreatedDate });
        expect(await assignGuildRoles(guild, discordId, { kind: 'verify' })).toMatchObject({
            success: true,
            value: { desired: ['verified', 'SE'], remove: ['waiting'] },
        });
    });

    it('does not remove roles for incomplete Microsoft profiles', async () => {
        const { guild, remove } = discord('verified');
        await UserModel.create({ ...profile, department: undefined });
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'incomplete-profile' });
        expect(remove).not.toHaveBeenCalled();
    });

    it('blocks direct bans even without a UWID, and checks linked accounts when available', async () => {
        const { guild, add, remove } = discord('waiting');
        await UserModel.create({ discordId, verified: false });
        await VerificationOverrideModel.create({ ...guildOverride, department: 'SE', o365CreatedDate: profile.o365CreatedDate });
        const log = jest.spyOn(Modlog, 'logInfoMessage').mockResolvedValue(undefined);
        const ban = await BanModel.create({ userId: discordId, guildId, uwid: profile.uwid, bannedBy: 'admin' });
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'banned', bannedUserId: discordId });
        expect(log.mock.calls[0][2]).not.toContain('linked');
        await ban.updateOne({ userId: 'another-account' });
        await UserModel.updateOne({ discordId }, profile);
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'banned', bannedUserId: 'another-account' });
        expect(log.mock.calls[1][2]).toContain('another-account');
        expect(log.mock.calls[1][2]).toContain('same Waterloo account');
        expect(log.mock.calls[1][2]).not.toContain(profile.uwid);
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        await ban.updateOne({ expiry: new Date(0) });
        expect((await assignGuildRoles(guild, discordId)).success).toBe(true);
    });

    it('distinguishes missing members, bots and unavailable Discord data', async () => {
        const { guild, member, fetch, add, remove } = discord('SE');
        fetch
            .mockRejectedValueOnce({ code: RESTJSONErrorCodes.UnknownMember })
            .mockRejectedValueOnce(new Error('Discord offline'))
            .mockRejectedValueOnce(new Error('Still offline'));
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'not-a-member' });
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'lookup-failed' });
        expect(fetch).toHaveBeenCalledTimes(3);
        member.user.bot = true;
        expect(await assignGuildRoles(guild, discordId)).toEqual({ success: false, error: 'bot' });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('checks the requesting server first and reports the roles in each server once', async () => {
        const other = discord();
        const first = discord('verified', 'SE');
        const firstGuildId = 'first-guild';
        Object.assign(first.guild, { id: firstGuildId, name: 'First' });
        await GuildConfigModel.create({ guildId: firstGuildId, enableVerification: true, verificationRules });
        await UserModel.create(profile);
        const client = {
            guilds: {
                cache: new Map([
                    [guildId, other.guild],
                    [firstGuildId, first.guild],
                ]),
            },
        } as unknown as Client;
        const onResult = jest.fn();
        const summary = await assignAllRoles(client, discordId, { firstGuildId, onResult });
        expect(summary).toMatchObject({ changed: 1, unchanged: 1 });
        expect(onResult.mock.calls).toEqual([
            [firstGuildId, { name: 'First', roles: ['verified', 'SE'] }],
            [guildId, { name: 'CS Club', roles: ['verified', 'SE'] }],
        ]);
        expect(first.fetch).toHaveBeenCalledTimes(1);
        expect(other.fetch).toHaveBeenCalledTimes(1);
    });

    it('retries a failed cross-server lookup before writing and only reports servers needing attention', async () => {
        const { guild, fetch, add } = discord();
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        await UserModel.create(profile);
        fetch.mockRejectedValueOnce(new Error('temporary failure'));
        expect(await assignAllRoles(client, discordId)).toMatchObject({ changed: 1, failed: 0, affectedServers: [] });
        expect(await readMetric('role_assignments_total', { result: 'changed' })).toBe(1);
        expect(await readMetric('role_assignments_total', { result: 'failed' })).toBe(0);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch).toHaveBeenLastCalledWith({ user: discordId, force: true });
        expect(add).toHaveBeenCalledTimes(2);
    });

    it('never discloses a server name if membership cannot be confirmed after a retry', async () => {
        const { guild, fetch, add, remove } = discord();
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        fetch.mockRejectedValue(new Error('offline'));
        const onResult = jest.fn();
        expect(await assignAllRoles(client, discordId, { onResult })).toMatchObject({ failed: 1, affectedServers: [] });
        expect(onResult).toHaveBeenCalledWith(guildId, { error: 'lookup-failed' });
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('names a confirmed server without including the banned account in the cross-server summary', async () => {
        const { guild, fetch } = discord();
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        jest.spyOn(Modlog, 'logInfoMessage').mockResolvedValue(undefined);
        await UserModel.create(profile);
        await BanModel.create({ userId: 'other-account', guildId, uwid: profile.uwid, bannedBy: 'admin' });
        const onResult = jest.fn();
        const result = await assignAllRoles(client, discordId, { onResult });
        expect(onResult).toHaveBeenCalledWith(guildId, { name: 'CS Club', error: 'banned' });
        expect(result).toMatchObject({ blocked: 1, failed: 0, affectedServers: ['CS Club'] });
        expect(JSON.stringify(result)).not.toContain('other-account');
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('does not report a nonmember to the modlog of an unrelated server with broken rules', async () => {
        const { guild, roles, fetch } = discord();
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        const log = jest.spyOn(Modlog, 'logInfoMessage').mockResolvedValue(undefined);
        roles.delete('SE');
        fetch.mockRejectedValueOnce({ code: RESTJSONErrorCodes.UnknownMember });
        const onResult = jest.fn();
        expect(await assignAllRoles(client, discordId, { onResult })).toMatchObject({ skipped: 1, failed: 0, affectedServers: [] });
        expect(onResult).toHaveBeenCalledWith(guildId, { error: 'not-a-member' });
        expect(log).not.toHaveBeenCalled();
    });

    it('reports no match even when the sync also removed roles', async () => {
        const { guild } = discord('SE');
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        await UserModel.create({ ...profile, department: 'Arts' });
        const onResult = jest.fn();
        expect(await assignAllRoles(client, discordId, { onResult })).toMatchObject({ changed: 1, noMatch: 1 });
        expect(onResult).toHaveBeenCalledWith(guildId, { name: 'CS Club', noMatch: true });
        expect(await assignAllRoles(client, discordId)).toMatchObject({ unchanged: 1, noMatch: 1 });
        expect(await readMetric('role_no_match_total', { source: 'other' })).toBe(2);
    });

    it('counts a planned nickname without changing or returning profile names in a bulk preview', async () => {
        const { guild, member, fetch, add, remove } = discord('verified', 'SE');
        await UserModel.create({ ...profile, givenName: 'Sample', surname: 'Private' });
        await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.renameType': 'FULL_NAME' } });
        const revision = (await GuildConfigCache.fetchConfig(guildId, true)).updatedAt?.getTime();
        const request = { kind: 'bulk', revision, cleanup: [] } as const;
        fetch.mockRejectedValueOnce(new Error('read failed'));
        const planned = await previewBulkRoles(guild, discordId, request);
        expect(planned).toMatchObject({ success: true, value: { add: [], remove: [], nicknameChanged: true } });
        expect(JSON.stringify(planned)).not.toMatch(/Sample|Private/);
        expect(fetch).toHaveBeenLastCalledWith({ user: discordId, force: true });
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(member.setNickname).not.toHaveBeenCalled();
        expect(await assignGuildRoles(guild, discordId, request)).toEqual(planned);
        expect(member.setNickname).toHaveBeenCalledWith('Sample Private');
    });

    it('keeps a successful result if the optional nickname or log update fails', async () => {
        const { guild, member } = discord();
        await UserModel.create({ ...profile, givenName: 'Test User', surname: 'Student' });
        await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.renameType': 'FIRST_NAME' } });
        await GuildConfigCache.fetchConfig(guildId, true);
        member.setNickname.mockRejectedValueOnce(new Error('nickname unavailable'));
        jest.spyOn(Modlog, 'logUserAction').mockRejectedValue(new Error('modlog unavailable'));
        expect(await assignGuildRoles(guild, discordId)).toMatchObject({
            success: true,
            value: { add: ['verified', 'SE'], nicknameChanged: false },
        });
        expect(member.setNickname).toHaveBeenCalledWith('Test');
    });

    it('waits for an earlier write and plans again before applying a new identity even if gateway events are delayed', async () => {
        const { guild, member, current, fetch, add, remove } = discord('verified', 'manual');
        const held = new Set(current.keys());
        await UserModel.create(profile);
        let started!: () => void;
        let release!: () => void;
        const adding = new Promise<void>((resolve) => {
            started = resolve;
        });
        const wait = new Promise<void>((resolve) => {
            release = resolve;
        });
        // Single-role writes return a clone in discord.js. The original stays stale until
        // a gateway event or an explicit REST refresh.
        fetch.mockImplementation(({ force }: { force?: boolean }) => {
            if (force) member.roles.cache = new Map([...held].map((id) => [id, role(id)]));
            return Promise.resolve(member);
        });
        add.mockImplementation(async (id) => {
            if (id === 'SE') {
                started();
                await wait;
            }
            held.add(id);
            return current;
        });
        remove.mockImplementation((id) => Promise.resolve(held.delete(id)));

        const first = assignGuildRoles(guild, discordId);
        await adding;
        await UserModel.updateOne({ discordId }, { department: 'CS' });
        const next = assignGuildRoles(guild, discordId);
        await new Promise((resolve) => setImmediate(resolve));
        release();
        const [, result] = await Promise.all([first, next]);
        expect(result).toMatchObject({ success: true, value: { remove: ['SE'], add: ['CS'] } });
        expect(held).toEqual(new Set(['verified', 'manual', 'CS']));
        expect(await previewGuildRoles(guild, discordId)).toMatchObject({ value: { add: [], remove: [] } });
    });

    it('recomputes the remaining work after partial failure and never counts a failed write as unchanged', async () => {
        await UserModel.create(profile);
        const { guild, add, remove, current } = discord('waiting');
        const client = { guilds: { cache: new Map([[guildId, guild]]) } } as unknown as Client;
        add.mockRejectedValueOnce(new Error('write failed'));
        const log = jest.spyOn(Modlog, 'logUserAction').mockResolvedValue(undefined);
        expect(await assignGuildRoles(guild, discordId)).toEqual({
            success: false,
            error: 'partial-update',
            action: 'add',
            roleId: 'verified',
        });
        expect(log.mock.calls[0][2]).toContain('add <@&verified>');
        expect(log.mock.calls[0][2]).not.toContain('<@&SE>');
        add.mockRejectedValueOnce(new Error('still unavailable'));
        expect(await assignAllRoles(client, discordId)).toMatchObject({
            changed: 0,
            unchanged: 0,
            failed: 1,
            affectedServers: ['CS Club'],
        });
        expect(await assignAllRoles(client, discordId)).toMatchObject({ changed: 1, failed: 0, affectedServers: [] });
        expect([...current.keys()]).toEqual(['verified', 'SE']);
        expect(remove).toHaveBeenCalledTimes(1);
        for (const result of ['partial', 'failed', 'changed']) {
            expect(await readMetric('role_assignments_total', { source: 'other', result })).toBe(1);
        }
        expect(await readMetric('role_changes_total', { action: 'remove' })).toBe(1);
        expect(await readMetric('role_changes_total', { action: 'add' })).toBe(2);
    });
});

it('accepts only complete verified profiles for automatic Microsoft verification', () => {
    for (const user of [
        null,
        { ...profile, verified: false },
        { ...profile, department: '' },
        { ...profile, o365CreatedDate: undefined },
        { ...profile, uwid: ' ' },
        { ...profile, o365CreatedDate: new Date(0) },
        { ...profile, o365CreatedDate: new Date('invalid') },
    ]) {
        expect(verifiedProfile(user)).toBeNull();
    }
});
