import type { Role } from 'discord.js';
import type { BulkResult } from '#services/bulkRoleSync';
import { syncPrompt, previewSummary, privateFailures } from './views';

const roles = Array.from({ length: 130 }, (_, i) => ({ id: String(10000000000000000000n + BigInt(i)), name: 'A'.repeat(100) }));
const available = new Map(roles.map((role) => [role.id, { ...role, editable: true } as Role]));
const current = roles.slice(0, 45);
const unverified = roles.slice(45, 90);
const cleanup = roles.slice(90);
const config = {
    guildId: 'server',
    prefix: '$',
    enableVerification: true,
    enableModlog: false,
    enablePins: false,
    verificationRules: {
        baseYear: -1,
        rules: [{ matchType: 'anything', department: 'any', yearMatch: 'all', roles: current }],
        unverified: { roles: unverified },
    },
};

it('lists every old role before cleanup or a retry, even with long examples and many current roles', () => {
    const prompt = syncPrompt(config, available, { title: 'Rules saved', released: cleanup });
    const ids = roles.map((role) => role.id);
    const examples = ['1', '2', '3'].map((userId) => ({
        userId,
        add: ids.slice(0, 45),
        remove: ids.slice(45, 90),
        nicknameChanged: true,
    }));
    const run: BulkResult = {
        total: 10,
        processed: 10,
        changed: 5,
        cleanupMembers: 5,
        unchanged: 0,
        skipped: 0,
        blocked: 0,
        failedIds: ['4', '5', '6', '7', '8'],
        outcome: 'complete',
        failures: ['4', '5', '6'].map((userId) => ({
            userId,
            problem: { success: false, error: 'unmanageable-roles', missing: current, restricted: ids.slice(45, 90) },
        })),
        impact: { members: 4, additions: 135, removals: 135, nicknames: 3, cleanupExamples: ['1', '2', '3'], examples },
    };
    const summary = previewSummary(run, cleanup);
    const preview = summary.embed.toJSON();
    expect(summary.components[0].toJSON().components[1]).toMatchObject({ label: 'Update & remove old roles' });
    expect(prompt.embed.toJSON().description).toContain('40 old roles');
    expect(prompt.components[0].toJSON().components).not.toContainEqual(expect.objectContaining({ custom_id: 'cleanup' }));
    expect(preview.description).toContain('135 role additions · 135 role removals · 3 nickname updates');
    expect(preview.description).toContain('I couldn’t check 5 members');
    expect(preview.description).toContain('and 42 more');
    expect(preview.description).not.toContain('<@4>');
    const retry = privateFailures(run, cleanup);
    expect(prompt.cleanup).toEqual(cleanup);
    expect(retry.components[0].toJSON().components[0]).toMatchObject({ custom_id: 'retry' });
    for (const embed of [preview, retry.embeds[0].toJSON()]) {
        expect(embed.description!.length).toBeLessThanOrEqual(4096);
        for (const { id } of cleanup) expect(embed.description).toContain(`<@&${id}>`);
    }
});

it('withholds cleanup if even one old role would be hidden or unmanageable', () => {
    const tooMany = [...cleanup, { id: 'extra', name: 'Last' }];
    const roles = new Map(available).set('extra', { id: 'extra', editable: true } as Role);
    expect(syncPrompt(config, roles, { title: 'Rules saved', released: tooMany }).cleanup).toEqual([]);
    roles.set(cleanup[0].id, { ...cleanup[0], editable: false } as Role);
    const prompt = syncPrompt(config, roles, { title: 'Rules saved', released: cleanup });
    expect(prompt.cleanup).toEqual([]);
    expect(prompt.embed.toJSON().description).toContain('Members keep <@&');
});

it('does not report an empty preview when the only member could not be checked', () => {
    const preview = previewSummary(
        {
            total: 1,
            processed: 1,
            changed: 0,
            unchanged: 0,
            skipped: 0,
            blocked: 0,
            cleanupMembers: 0,
            failedIds: ['1'],
            failures: [{ userId: '1', problem: { success: false, error: 'lookup-failed' } }],
            outcome: 'complete',
            impact: { members: 0, additions: 0, removals: 0, nicknames: 0, cleanupExamples: [], examples: [] },
        },
        [cleanup[0]]
    );
    const description = preview.embed.toJSON().description;
    expect(description).toContain('I couldn’t check 1 member');
    expect(description).not.toContain('up to date');
    expect(description).toContain(`<@&${cleanup[0].id}>`);
    expect(preview.components[0].toJSON().components[1]).toMatchObject({ label: 'Update & remove old role' });
});
