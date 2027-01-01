import type { Guild } from 'discord.js';
import { startBulkRun } from '#src/observability/metrics';
import { logger } from '#util/logger';
import {
    assignGuildRoles,
    assignmentStatus,
    previewBulkRoles,
    type RoleUpdate,
    type BulkRequest,
    type SyncProblem,
} from './roleAssignmentService';

export type BulkScope = Pick<BulkRequest, 'revision' | 'cleanup'>;
export type BulkAction = BulkScope & ({ kind: 'preview' | 'sync' } | { kind: 'retry'; memberIds: readonly string[] });

type Impact = {
    members: number;
    additions: number;
    removals: number;
    nicknames: number;
    cleanupExamples: string[];
    examples: { userId: string; add: readonly string[]; remove: readonly string[]; nicknameChanged: boolean }[];
};

export type BulkProgress = {
    total: number;
    processed: number;
    changed: number;
    cleanupMembers: number;
    unchanged: number;
    skipped: number;
    blocked: number;
    failedIds: string[];
    failures: { userId: string; problem: SyncProblem }[];
    impact?: Impact;
};

export type BulkResult = BulkProgress & { outcome: 'complete' | 'cancelled' | 'settings-changed' | 'interrupted' };

// Each retry processes the previous failures in order. Keep any it did
// not reach so cancelling a retry cannot make failures disappear.
export function mergeRetry(previous: BulkResult, retry: BulkResult): BulkResult {
    return {
        ...previous,
        changed: previous.changed + retry.changed,
        cleanupMembers: previous.cleanupMembers + retry.cleanupMembers,
        unchanged: previous.unchanged + retry.unchanged,
        skipped: previous.skipped + retry.skipped,
        blocked: previous.blocked + retry.blocked,
        failedIds: retry.failedIds.concat(previous.failedIds.slice(retry.processed)),
        failures: retry.failures,
    };
}

// Cleanup extends the managed set without changing which roles a rule grants.
// Split out those removals so one read-only scan can show both choices.
function recordChange(progress: BulkProgress, userId: string, plan: RoleUpdate, retired: ReadonlySet<string>) {
    const { impact } = progress;
    if (plan.remove.some((id) => retired.has(id))) {
        progress.cleanupMembers++;
        if (impact && impact.cleanupExamples.length < 3) impact.cleanupExamples.push(userId);
    }
    if (!impact) return;

    const { add, nicknameChanged } = plan;
    const remove = plan.remove.filter((id) => !retired.has(id));
    if (!add.length && !remove.length && !nicknameChanged) return;

    impact.members++;
    impact.additions += add.length;
    impact.removals += remove.length;
    if (nicknameChanged) impact.nicknames++;
    if (impact.examples.length < 3) impact.examples.push({ userId, add, remove, nicknameChanged });
}

// Discord limits full Gateway member requests to one per server every 30 seconds.
// Page through REST instead so a sync can follow a preview immediately. Each page
// refreshes discord.js's member cache for the subsequent role checks.
async function listMemberIds(guild: Guild, signal: AbortSignal) {
    const ids: string[] = [];
    let after: string | undefined;
    const limit = 1000;
    while (!signal.aborted) {
        const page = await guild.members.list({ limit, after });
        for (const [id, member] of page) {
            if (!member.user.bot) ids.push(id);
        }
        // Discord paginates the full roster, including bots.
        if (page.size < limit) break;
        after = [...page.keys()].reduce((max, id) => (BigInt(id) > BigInt(max) ? id : max));
    }
    return ids;
}

export async function runBulkSync(
    guild: Guild,
    action: BulkAction,
    signal: AbortSignal,
    report: (progress: BulkProgress) => Promise<void>
): Promise<BulkResult> {
    const preview = action.kind === 'preview';
    const progress: BulkProgress = {
        total: 0,
        processed: 0,
        changed: 0,
        cleanupMembers: 0,
        unchanged: 0,
        skipped: 0,
        blocked: 0,
        failedIds: [],
        failures: [],
        impact: preview ? { members: 0, additions: 0, removals: 0, nicknames: 0, examples: [], cleanupExamples: [] } : undefined,
    };
    const context = { server: guild.name, action: action.kind };
    const failures: Record<string, number> = {};
    logger.info(context, 'Bulk verification started');
    const stop = startBulkRun(action.kind);

    function finish(outcome: BulkResult['outcome'], err?: unknown): BulkResult {
        const { total, processed, changed, unchanged, skipped, blocked, failedIds } = progress;
        const result = outcome === 'complete' && failedIds.length ? 'with_failures' : outcome;
        const durationMs = stop(result);
        const summary = { ...context, result, durationMs, total, processed, changed, unchanged, skipped, blocked, failures };
        if (outcome === 'interrupted') logger.error({ ...summary, err }, 'Bulk verification interrupted');
        else logger.info(summary, 'Bulk verification finished');
        return { ...progress, outcome };
    }

    const retired = new Set(action.cleanup.map(({ id }) => id));
    const request: BulkRequest = { kind: 'bulk', revision: action.revision, cleanup: action.cleanup, refresh: action.kind === 'retry' };
    try {
        const targets = action.kind === 'retry' ? action.memberIds : await listMemberIds(guild, signal);
        if (signal.aborted) return finish('cancelled');
        progress.total = targets.length;
        if (targets.length) await report(progress);
        let lastUpdate = Date.now();
        for (const userId of targets) {
            // Finish one member's full update before honoring a cancellation.
            if (signal.aborted) return finish('cancelled');
            const result = preview ? await previewBulkRoles(guild, userId, request) : await assignGuildRoles(guild, userId, request);
            if (!result.success && (result.error === 'disabled' || result.error === 'settings-changed')) {
                return finish('settings-changed');
            }
            const status = assignmentStatus(result);
            if (status === 'failed') {
                progress.failedIds.push(userId);
                if (!result.success) {
                    failures[result.error] = (failures[result.error] ?? 0) + 1;
                    if (progress.failures.length < 3) progress.failures.push({ userId, problem: result });
                }
            } else {
                progress[status]++;
                if (status === 'changed' && result.success) recordChange(progress, userId, result.value, retired);
            }
            progress.processed++;
            if (progress.processed < progress.total && Date.now() - lastUpdate >= 8000 && !signal.aborted) {
                await report(progress);
                lastUpdate = Date.now();
            }
        }
        return finish('complete');
    } catch (error) {
        return finish('interrupted', error);
    }
}
