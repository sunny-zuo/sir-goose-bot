import { registry } from '#src/observability/metrics';
import { readMetric } from '#src/observability/__tests__/readMetric';
import { logger } from '#util/logger';
import type { Guild } from 'discord.js';
import { runBulkSync } from './bulkRoleSync';
import * as assignment from './roleAssignmentService';

jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
beforeEach(() => {
    registry.resetMetrics();
    jest.clearAllMocks();
});
afterEach(() => jest.restoreAllMocks());

const scope = { revision: 123, cleanup: [] };
// Use IDs above Number.MAX_SAFE_INTEGER. The cursor is the highest user ID on the page.
const first = 1000000000000000000n;
const human = { user: { bot: false } };
const bot = { user: { bot: true } };
const page = new Map(Array.from({ length: 1000 }, (_, n) => [String(first + BigInt(999 - n)), n === 0 ? bot : human] as const));
const next = String(first + 1000n);

it('visits each person once per pass even when a bot has the highest ID on a full page', async () => {
    const list = jest.fn(({ after }) => Promise.resolve(after ? new Map([[next, human]]) : page));
    const guild = { id: 'guild', members: { list } } as unknown as Guild;
    const skipped = { success: false, error: 'unverified' } as const;
    const preview = jest.spyOn(assignment, 'previewBulkRoles').mockResolvedValue(skipped);
    const sync = jest.spyOn(assignment, 'assignGuildRoles').mockResolvedValue(skipped);
    const signal = new AbortController().signal;
    for (const kind of ['preview', 'sync'] as const) {
        const result = await runBulkSync(guild, { ...scope, kind }, signal, jest.fn());
        expect(result).toMatchObject({ outcome: 'complete', total: 1000, processed: 1000, skipped: 1000 });
        if (kind === 'preview') expect(sync).not.toHaveBeenCalled();
    }
    expect(list).toHaveBeenCalledTimes(4);
    expect(list).toHaveBeenNthCalledWith(2, { limit: 1000, after: String(first + 999n) });
    const people = [...page.keys()].slice(1).concat(next);
    for (const calls of [preview.mock.calls, sync.mock.calls]) {
        expect(calls.map(([, id]) => id)).toEqual(people);
    }
});

it('does not start writing if a later page fails to load', async () => {
    const list = jest.fn().mockResolvedValueOnce(page).mockRejectedValueOnce(new Error('offline'));
    const guild = { id: 'guild', members: { list } } as unknown as Guild;
    const sync = jest.spyOn(assignment, 'assignGuildRoles');
    const result = await runBulkSync(guild, { ...scope, kind: 'sync' }, new AbortController().signal, jest.fn());
    expect(result).toMatchObject({ outcome: 'interrupted', processed: 0 });
    expect(sync).not.toHaveBeenCalled();
    expect(await readMetric('bulk_in_progress', { action: 'sync' })).toBe(0);
    expect(await readMetric('bulk_runs_total', { action: 'sync', result: 'interrupted' })).toBe(1);
});

it('counts members once and keeps the usual role changes separate from optional removals', async () => {
    const members = new Map(['1', '2', '3', '4', '5'].map((id) => [id, human]));
    const guild = { id: 'guild', members: { list: jest.fn().mockResolvedValue(members) } } as unknown as Guild;
    const cleanup = [
        { id: 'old', name: 'Old' },
        { id: 'older', name: 'Older' },
    ];
    jest.spyOn(assignment, 'previewBulkRoles').mockImplementation((_, id) =>
        Promise.resolve({
            success: true,
            value: {
                selection: { kind: 'no-match' },
                desired: [],
                add: [],
                remove: id === '4' ? ['old', 'current'] : id === '5' ? [] : ['old', 'older'],
                nicknameChanged: id === '5',
            },
        })
    );
    const result = await runBulkSync(guild, { ...scope, kind: 'preview', cleanup }, new AbortController().signal, jest.fn());
    expect(result).toMatchObject({
        changed: 5,
        cleanupMembers: 4,
        impact: {
            members: 2,
            removals: 1,
            nicknames: 1,
            examples: [
                { userId: '4', remove: ['current'] },
                { userId: '5', remove: [], nicknameChanged: true },
            ],
            cleanupExamples: ['1', '2', '3'],
        },
    });
});

it('counts a failed sync and its retry independently, logging only grouped failures', async () => {
    const memberId = 'private-member';
    const list = jest.fn().mockResolvedValue(new Map([[memberId, human]]));
    const guild = { name: 'CS Club', members: { list } } as unknown as Guild;
    jest.spyOn(assignment, 'assignGuildRoles')
        .mockResolvedValueOnce({ success: false, error: 'partial-update', action: 'add', roleId: 'private-role' })
        .mockResolvedValueOnce({ success: false, error: 'not-a-member' });
    const signal = new AbortController().signal;
    const running: number[] = [];
    const result = await runBulkSync(guild, { ...scope, kind: 'sync' }, signal, async () => {
        running.push(await readMetric('bulk_in_progress', { action: 'sync' }));
    });
    expect(running).toEqual([1]);
    expect(result.failedIds).toEqual([memberId]);
    await runBulkSync(guild, { ...scope, kind: 'retry', memberIds: result.failedIds }, signal, jest.fn());
    expect(await readMetric('bulk_in_progress', { action: 'sync' })).toBe(0);
    expect(await readMetric('bulk_runs_total', { action: 'sync', result: 'with_failures' })).toBe(1);
    expect(await readMetric('bulk_runs_total', { action: 'retry', result: 'complete' })).toBe(1);
    expect(logger.info).toHaveBeenCalledTimes(4);
    expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ server: 'CS Club', failures: { 'partial-update': 1 } }),
        'Bulk verification finished'
    );
    expect(JSON.stringify(jest.mocked(logger.info).mock.calls)).not.toContain('private-');
});

it('closes a cancelled preview and a sync stopped by a settings change', async () => {
    const guild = { members: { list: jest.fn().mockResolvedValue(new Map([[next, human]])) } } as unknown as Guild;
    await runBulkSync(guild, { ...scope, kind: 'preview' }, AbortSignal.abort(), jest.fn());
    jest.spyOn(assignment, 'assignGuildRoles').mockResolvedValue({ success: false, error: 'settings-changed' });
    await runBulkSync(guild, { ...scope, kind: 'sync' }, new AbortController().signal, jest.fn());
    expect(await readMetric('bulk_runs_total', { action: 'preview', result: 'cancelled' })).toBe(1);
    expect(await readMetric('bulk_runs_total', { action: 'sync', result: 'settings-changed' })).toBe(1);
});
