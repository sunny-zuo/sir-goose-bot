import { Guild, GuildMember, PermissionsBitField, RESTJSONErrorCodes, Role, Snowflake } from 'discord.js';
import { isDeepStrictEqual } from 'node:util';
import BanModel from '#models/ban.model';
import GuildModel, { GuildConfig } from '#models/guildConfig.model';
import type { User } from '#models/user.model';
import type Client from '#src/Client';
import type { Identity } from '#src/verification/identity';
import { calculateRolePlan, RolePlan } from '#src/verification/roles';
import { ResultError, ResultSuccess } from '#types/index';
import { RoleData, VerificationRules } from '#types/Verification';
import { GuildConfigCache } from '#util/guildConfigCache';
import { recordAssignment, recordRoleChange } from '#src/observability/metrics';
import { logger } from '#util/logger';
import { Modlog } from '#util/modlog';
import { guildRoleRules, GuildRuleProblem } from './guildRoleRules';
import { describeProblem } from '#util/roleMessages';
import { GuildOverrideChange, loadIdentity } from './verificationIdentity';
import type { RuleDraft } from './ruleImport';

type WriteFailure = ResultError<'update-failed' | 'partial-update'> & { action: 'add' | 'remove'; roleId: string };

export type SyncProblem =
    | GuildRuleProblem
    | ResultError<'plan-changed'>
    | ResultError<'settings-changed' | 'not-a-member' | 'bot' | 'unverified' | 'existing-override' | 'incomplete-profile' | 'lookup-failed'>
    | (ResultError<'banned'> & { bannedUserId: string })
    | WriteFailure;

export type RoleUpdate = RolePlan & { nicknameChanged: boolean };
export type AssignmentResult = ResultSuccess<RoleUpdate> | SyncProblem;
export type RolePreview = ResultSuccess<RolePlan> | SyncProblem;
export type AdminSyncPreview = ResultSuccess<RolePlan> & { hasGuildOverride: boolean };

type PreparedMember = {
    member: GuildMember;
    plan: RolePlan;
    config?: VerificationRules;
    user: User | null;
    overrideCreator?: string;
};

type PreviewRequest = { kind: 'override-preview'; change?: GuildOverrideChange } | { kind: 'admin-sync' };

export type BulkRequest = { kind: 'bulk'; revision: number | undefined; cleanup: readonly RoleData[]; refresh?: boolean };

type SyncRequest =
    | { kind: 'sync' | 'verify' }
    | { kind: 'create-override' | 'delete-override'; approved: RolePlan }
    | { kind: 'admin-sync'; approved: RolePlan; requestedBy: Snowflake }
    | BulkRequest;

type RoleMember = {
    member: GuildMember;
    user: User | null;
    identity: Identity;
    overrideCreator?: string;
};

async function loadRoleMember(
    guild: Guild,
    userId: string,
    { force = true, change, skipUnverified }: { force?: boolean; change?: GuildOverrideChange; skipUnverified?: boolean } = {}
): Promise<ResultSuccess<RoleMember> | SyncProblem> {
    // Confirm membership before looking up verification or ban data.
    const member = await guild.members.fetch({ user: userId, force });
    if (member.user.bot) return { success: false, error: 'bot' };

    const { user, guildOverride, identity } = await loadIdentity(userId, guild.id, change);
    if (change?.kind === 'create' && guildOverride) return { success: false, error: 'existing-override' };
    if (skipUnverified && identity.kind === 'unverified') return { success: false, error: 'unverified' };

    const ban = await BanModel.findOne({
        guildId: guild.id,
        unbanned: false,
        $and: [
            { $or: [{ expiry: { $gte: new Date() } }, { expiry: { $exists: false } }] },
            { $or: user?.uwid ? [{ userId }, { uwid: user.uwid }] : [{ userId }] },
        ],
    })
        .select('userId')
        .lean();
    if (ban) return { success: false, error: 'banned', bannedUserId: ban.userId };

    if (identity.kind === 'unverified' && user?.verified) return { success: false, error: 'incomplete-profile' };
    return { success: true, value: { member, user, identity, overrideCreator: guildOverride?.createdBy } };
}

function memberError(error: unknown): SyncProblem {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === RESTJSONErrorCodes.UnknownMember || code === RESTJSONErrorCodes.UnknownUser) {
        return { success: false, error: 'not-a-member' };
    }
    return { success: false, error: 'lookup-failed' };
}

function planMemberRoles(
    { member, identity }: RoleMember,
    config: GuildConfig,
    available: ReadonlyMap<string, Role>,
    unverifiedMode: 'reconcile' | 'add-only',
    cleanup?: readonly RoleData[]
): RolePreview {
    const rules = guildRoleRules(config, available, { cleanup, unverified: identity.kind === 'unverified' });
    if (!rules.success) return rules;
    return {
        success: true,
        value: calculateRolePlan({ identity, rules: rules.value, currentRoleIds: new Set(member.roles.cache.keys()), unverifiedMode }),
    };
}

async function prepareMember(
    guild: Guild,
    userId: string,
    request: SyncRequest | PreviewRequest,
    forceRefresh = false
): Promise<ResultSuccess<PreparedMember> | SyncProblem> {
    try {
        const initial = await GuildConfigCache.fetchConfig(guild.id);
        if (!initial.enableVerification) return { success: false, error: 'disabled' };

        const bulk = request.kind === 'bulk' ? request : undefined;
        const data = await loadRoleMember(guild, userId, {
            // A full scan loads every member up front. Targeted retries and queued writes need fresh roles.
            force: !bulk || bulk.refresh || forceRefresh,
            change: request.kind === 'override-preview' ? request.change : undefined,
            skipUnverified: !!bulk && !initial.verificationRules?.unverified?.roles?.length,
        });
        if (!data.success) return data;
        const { member, user, identity, overrideCreator } = data.value;

        // A verification request without an eligible identity needs a sign-in link.
        // Do not apply unverified roles or require a working ruleset just to sign in.
        if (identity.kind === 'unverified' && request.kind === 'verify') {
            return { success: false, error: 'incomplete-profile' };
        }

        // An admin may have edited the rules while this request waited on Discord or Mongo.
        const adminSync = request.kind === 'admin-sync';
        // The returned role list excludes deleted roles that can linger in the cache.
        const [config, available] = await Promise.all([
            GuildConfigCache.fetchConfig(guild.id, adminSync),
            adminSync ? guild.roles.fetch() : guild.roles.cache,
        ]);
        if (bulk && config.updatedAt?.getTime() !== bulk.revision) return { success: false, error: 'settings-changed' };
        const plan = planMemberRoles(data.value, config, available, bulk || adminSync ? 'add-only' : 'reconcile', bulk?.cleanup);
        if (!plan.success) return plan;
        return {
            success: true,
            value: { member, plan: plan.value, config: config.verificationRules, user, overrideCreator },
        };
    } catch (error) {
        return memberError(error);
    }
}

// Previews wait for an in-flight write, but never join the write queue themselves.
async function preparePreview(guild: Guild, userId: string, request: PreviewRequest) {
    await activeSyncs.get(`${guild.id}:${userId}`);
    return prepareMember(guild, userId, request);
}

export async function previewGuildRoles(guild: Guild, userId: string, change?: GuildOverrideChange): Promise<RolePreview> {
    const prepared = await preparePreview(guild, userId, { kind: 'override-preview', change });
    return prepared.success ? { success: true, value: prepared.value.plan } : prepared;
}

// Both sides use the same identity and Discord roles. A draft can be tried
// before verification is enabled, or while the existing rules need repair.
export async function previewRuleChange(
    guild: Guild,
    requesterId: string,
    draft: RuleDraft,
    userId = requesterId
): Promise<ResultSuccess<{ before?: RolePlan; after: RolePlan }> | SyncProblem> {
    try {
        await activeSyncs.get(`${guild.id}:${userId}`);
        // A server can turn verification off while the member picker is open.
        // Only the requester's own preview is available during setup.
        if (userId !== requesterId) {
            if (!draft.current.enableVerification) return { success: false, error: 'disabled' };
            const enabled = await GuildModel.exists({ guildId: guild.id, enableVerification: true, updatedAt: draft.current.updatedAt });
            if (!enabled) return { success: false, error: 'settings-changed' };
        }
        const data = await loadRoleMember(guild, userId);
        if (!data.success) return data;
        const current = { ...draft.current, enableVerification: true };
        const before = planMemberRoles(data.value, current, draft.available, 'add-only');
        const after = planMemberRoles(data.value, { ...current, verificationRules: draft.rules }, draft.available, 'add-only');
        if (!after.success) return after;
        return { success: true, value: { before: before.success ? before.value : undefined, after: after.value } };
    } catch (error) {
        return memberError(error);
    }
}

export async function previewAdminSync(guild: Guild, userId: string): Promise<AdminSyncPreview | SyncProblem> {
    const prepared = await preparePreview(guild, userId, { kind: 'admin-sync' });
    if (!prepared.success) return prepared;
    const { plan, overrideCreator } = prepared.value;
    return { success: true, value: plan, hasGuildOverride: Boolean(overrideCreator) };
}

// Serialize the entire read/plan/write sequence for one membership. Other members
// and guilds can still synchronize independently.
const activeSyncs = new Map<string, Promise<AssignmentResult>>();

export async function assignGuildRoles(guild: Guild, userId: string, request: SyncRequest = { kind: 'sync' }): Promise<AssignmentResult> {
    const key = `${guild.id}:${userId}`;
    const previous = activeSyncs.get(key);
    const run = () => syncMember(guild, userId, request, previous !== undefined);
    const current = previous ? previous.then(run, run) : run();
    activeSyncs.set(key, current);
    try {
        const result = await current;
        // A first /verify requests a sign-in link before any roles can be checked.
        if (!result.success && request.kind === 'verify' && result.error === 'incomplete-profile') return result;
        const source = request.kind === 'bulk' ? 'bulk' : 'other';
        const status = !result.success && result.error === 'partial-update' ? 'partial' : assignmentStatus(result);
        recordAssignment(source, status, result.success && result.value.selection.kind === 'no-match');
        if (source !== 'bulk' && status === 'failed' && !result.success && result.error !== 'update-failed') {
            logger.warn({ server: guild.name, reason: result.error }, 'Could not plan verification roles');
        }
        return result;
    } finally {
        if (activeSyncs.get(key) === current) activeSyncs.delete(key);
    }
}

async function prepareForSync(guild: Guild, userId: string, request: SyncRequest, queued: boolean) {
    const prepared = await prepareMember(guild, userId, request, queued);
    // A failed read made no writes. Retry once with fresh Discord data and the
    // same approved config revision. Never replay a partially applied plan.
    if (!prepared.success && prepared.error === 'lookup-failed') return prepareMember(guild, userId, request, true);
    return prepared;
}

export async function previewBulkRoles(guild: Guild, userId: string, request: BulkRequest): Promise<AssignmentResult> {
    const pending = activeSyncs.get(`${guild.id}:${userId}`);
    await pending;
    const prepared = await prepareForSync(guild, userId, request, !!pending);
    if (!prepared.success) return prepared;
    return { success: true, value: { ...prepared.value.plan, nicknameChanged: plannedNickname(prepared.value) !== undefined } };
}

async function syncMember(guild: Guild, userId: string, request: SyncRequest, queued: boolean): Promise<AssignmentResult> {
    const prepared = await prepareForSync(guild, userId, request, queued);
    // Overrides have their own audit entry and bulk runs report one summary.
    const log = request.kind === 'verify' || request.kind === 'sync';
    if (!prepared.success) {
        if (log)
            await logBlocked(guild, userId, prepared).catch((error) =>
                logger.warn({ err: error, server: guild.name }, 'Failed to log blocked verification')
            );
        return prepared;
    }

    const { member, plan } = prepared.value;
    if ('approved' in request && !isDeepStrictEqual(request.approved, plan)) {
        // The override is already saved. On revocation, still remove access both plans agree is stale.
        if (request.kind === 'delete-override') {
            const remove = plan.remove.filter((id) => request.approved.remove.includes(id));
            const failure = await applyRoleChanges(member, { remove, add: [] });
            if (failure) return failure;
        }
        return { success: false, error: 'plan-changed' };
    }
    const reason = request.kind === 'admin-sync' ? `Sync verification roles requested by ${request.requestedBy}` : undefined;
    const failure = await applyRoleChanges(member, plan, reason, request.kind === 'bulk');
    if (failure) {
        if (log) {
            const reason = `Could not sync ${member}. ${describeProblem(failure)}`;
            await Modlog.logUserAction(guild, member.user, reason, 'Red').catch((error) =>
                logger.warn({ err: error, server: guild.name }, 'Failed to log role error')
            );
        }
        return failure;
    }

    // The admin approved role changes only. Do not apply profile names.
    if (request.kind === 'admin-sync') return { success: true, value: { ...plan, nicknameChanged: false } };
    const nicknameChanged = await updateNickname(prepared.value).catch((error) => {
        if (request.kind !== 'bulk') logger.warn({ server: guild.name, err: error }, 'Roles synced but nickname update failed');
        return false;
    });
    if (log)
        await logAssignment(prepared.value).catch((error) =>
            logger.warn({ err: error, server: guild.name }, 'Failed to log role assignment')
        );
    return { success: true, value: { ...plan, nicknameChanged } };
}

// Passing an array to discord.js replaces the entire role set. Single-ID writes
// preserve unrelated grants. Stop at the first failure and name that operation.
async function applyRoleChanges(
    member: GuildMember,
    plan: Pick<RolePlan, 'add' | 'remove'>,
    reason = 'Sync verification roles',
    bulk = false
): Promise<WriteFailure | undefined> {
    let applied = 0;
    for (const action of ['remove', 'add'] as const) {
        for (const roleId of plan[action]) {
            try {
                await member.roles[action](roleId, reason);
            } catch (error) {
                const failure: WriteFailure = { success: false, error: applied ? 'partial-update' : 'update-failed', action, roleId };
                if (!bulk) logger.error({ err: error, server: member.guild.name, applied, action }, 'Verification role update failed');
                return failure;
            }
            applied++;
            recordRoleChange(action);
        }
    }
}

async function logBlocked(guild: Guild, userId: string, problem: SyncProblem): Promise<void> {
    let reason: string;
    if (problem.error === 'banned') {
        // The alternate Discord ID belongs only in the server's moderation log.
        reason =
            problem.bannedUserId === userId
                ? 'This member is banned.'
                : `The same Waterloo account is linked to a banned Discord account (ID ${problem.bannedUserId}).`;
    } else if (problem.error === 'unmanageable-roles' || problem.error === 'invalid-rules') {
        reason = describeProblem(problem);
    } else {
        return;
    }
    await Modlog.logInfoMessage(guild, 'Verification blocked', `Could not sync <@${userId}>. ${reason}`, 'Red');
}

function plannedNickname({ member, user, config, plan }: PreparedMember): string | undefined {
    if (plan.selection.kind === 'unverified' || !user?.verified || !user.givenName || !user.surname) return;
    if (!config || (config.renameType !== 'FULL_NAME' && config.renameType !== 'FIRST_NAME')) return;
    if (member.nickname && !config.forceRename) return;
    if (!member.manageable || !member.guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageNicknames)) return;
    const name = config.renameType === 'FIRST_NAME' ? user.givenName.split(' ')[0] : `${user.givenName} ${user.surname}`;
    if (member.nickname !== name) return name;
}

async function updateNickname(prepared: PreparedMember): Promise<boolean> {
    const name = plannedNickname(prepared);
    if (name === undefined) return false;
    await prepared.member.setNickname(name);
    return true;
}

async function logAssignment({ member, plan, overrideCreator, user }: PreparedMember): Promise<void> {
    const change = [
        plan.add.length ? `Added ${plan.add.map((id) => `<@&${id}>`).join(', ')}.` : '',
        plan.remove.length ? `Removed ${plan.remove.map((id) => `<@&${id}>`).join(', ')}.` : '',
    ]
        .filter(Boolean)
        .join(' ');
    const noMatch = plan.selection.kind === 'no-match' && user?.verifyRequestedServerId === member.guild.id;
    if (!change && !noMatch) return;
    // Only guild overrides are visible to server admins.
    const source = overrideCreator ? ` Guild override by <@${overrideCreator}>.` : '';
    await Modlog.logUserAction(
        member.guild,
        member.user,
        `Verification for ${member}. ${change || 'No rule matched.'}${source}`,
        change ? 'Green' : 'Blue'
    );
}

export function assignmentStatus(result: AssignmentResult) {
    if (!result.success) {
        if (result.error === 'bot' || result.error === 'not-a-member' || result.error === 'unverified' || result.error === 'disabled')
            return 'skipped';
        if (result.error === 'banned') return 'blocked';
        return 'failed';
    }
    const { add, remove, nicknameChanged } = result.value;
    return add.length || remove.length || nicknameChanged ? 'changed' : 'unchanged';
}

// Only expose data the member can see. Moderation IDs and the raw assignment
// result stay here, even when a caller wants live updates.
export type ServerRoleUpdate =
    { name: string; roles: string[] } | { name: string; noMatch: true } | { name?: string; error: SyncProblem['error'] };

type SyncOptions = {
    firstGuildId?: Snowflake;
    onResult?: (guildId: Snowflake, update: ServerRoleUpdate) => void;
};

export async function assignAllRoles(client: Client, userId: Snowflake, { firstGuildId, onResult }: SyncOptions = {}) {
    const affectedServers: string[] = [];
    const summary = { changed: 0, unchanged: 0, blocked: 0, failed: 0, skipped: 0, noMatch: 0, affectedServers };

    async function sync(guildId: Snowflake) {
        const guild = client.guilds.cache.get(guildId);
        if (!guild) return;
        const result = await assignGuildRoles(guild, userId);
        const status = assignmentStatus(result);
        summary[status]++;
        if (!result.success) {
            // Discord may have failed before confirming membership.
            const confirmed = status !== 'skipped' && result.error !== 'lookup-failed';
            if (confirmed) affectedServers.push(guild.name);
            onResult?.(guildId, { name: confirmed ? guild.name : undefined, error: result.error });
        } else if (result.value.selection.kind === 'no-match') {
            summary.noMatch++;
            onResult?.(guildId, { name: guild.name, noMatch: true });
        } else {
            onResult?.(guildId, {
                name: guild.name,
                roles: result.value.desired.map((id) => guild.roles.cache.get(id)?.name ?? 'Unknown role'),
            });
        }
    }

    // The requesting server does not have to wait for the full server list.
    if (firstGuildId) await sync(firstGuildId);
    const configs = await GuildModel.find({ enableVerification: true }).select('guildId').lean();
    for (const { guildId } of configs) {
        if (guildId !== firstGuildId) await sync(guildId);
    }
    return summary;
}
