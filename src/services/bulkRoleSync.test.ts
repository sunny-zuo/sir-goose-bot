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
