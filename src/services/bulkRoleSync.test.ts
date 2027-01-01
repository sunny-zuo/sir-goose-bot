import type { Guild } from 'discord.js';
import { runBulkSync } from './bulkRoleSync';
import * as assignment from './roleAssignmentService';

jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
afterEach(() => jest.restoreAllMocks());

const scope = { revision: 123, cleanup: [] };
// Use IDs above Number.MAX_SAFE_INTEGER. The cursor is the highest user ID on the page.
const first = 1000000000000000000n;
const page = new Map(Array.from({ length: 1000 }, (_, n) => [String(first + BigInt(999 - n)), {}]));
const next = String(first + 1000n);

it('can scan a large server twice in quick succession and visit each member once per pass', async () => {
    const list = jest.fn(({ after }) => Promise.resolve(after ? new Map([[next, {}]]) : page));
    const guild = { id: 'guild', members: { list } } as unknown as Guild;
    const skipped = { success: false, error: 'bot' } as const;
    const preview = jest.spyOn(assignment, 'previewBulkRoles').mockResolvedValue(skipped);
    const sync = jest.spyOn(assignment, 'assignGuildRoles').mockResolvedValue(skipped);
    const signal = new AbortController().signal;
    for (const kind of ['preview', 'sync'] as const) {
        const result = await runBulkSync(guild, { ...scope, kind }, signal, jest.fn());
        expect(result).toMatchObject({ outcome: 'complete', total: 1001, processed: 1001, skipped: 1001 });
        if (kind === 'preview') expect(sync).not.toHaveBeenCalled();
    }
    expect(list).toHaveBeenCalledTimes(4);
    expect(list).toHaveBeenNthCalledWith(2, { limit: 1000, after: String(first + 999n) });
    for (const calls of [preview.mock.calls, sync.mock.calls]) {
        expect(calls.map(([, id]) => id)).toEqual([...page.keys(), next]);
    }
});

it('does not start writing if a later page fails to load', async () => {
    const list = jest.fn().mockResolvedValueOnce(page).mockRejectedValueOnce(new Error('offline'));
    const guild = { id: 'guild', members: { list } } as unknown as Guild;
    const sync = jest.spyOn(assignment, 'assignGuildRoles');
    const result = await runBulkSync(guild, { ...scope, kind: 'sync' }, new AbortController().signal, jest.fn());
    expect(result).toMatchObject({ outcome: 'interrupted', processed: 0 });
    expect(sync).not.toHaveBeenCalled();
});

it('counts members once and keeps the usual role changes separate from optional removals', async () => {
    const members = new Map(['1', '2', '3', '4', '5'].map((id) => [id, {}]));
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
