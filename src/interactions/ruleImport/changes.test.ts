import { ruleChanges, summarizeRules } from './changes';

const student = { id: '10', name: 'Verified' };
const engineering = { id: '11', name: 'Engineering' };
const everyone = { department: 'any', matchType: 'anything', yearMatch: 'all', roles: [student] };
const specific = { ...everyone, department: 'ENG/', matchType: 'begins', yearMatch: 'equal', year: 2025, roles: [engineering] };
const saved = { baseYear: -1, rules: [specific, everyone] };

it('shows only the inserted or removed rule when the following rules shift together', () => {
    const withExtra = { ...saved, rules: [specific, { ...specific, year: 2026 }, everyone] };
    const added = ruleChanges(saved, withExtra);
    const removed = ruleChanges(withExtra, saved);
    expect(added).toEqual([expect.stringMatching(/Added #2.*2026.*<@&11>/)]);
    expect(removed).toEqual([expect.stringMatching(/Removed #2.*2026.*<@&11>/)]);
});

it('distinguishes an edited grant from clearing unverified roles', () => {
    const previous = { ...saved, unverified: { roles: [student] } };
    const next = { ...saved, rules: [{ ...specific, roles: [student] }, everyone] };
    expect(ruleChanges(previous, next)).toEqual([
        expect.stringMatching(/Unverified roles.*<@&10> → None/),
        expect.stringMatching(/#1.*<@&11> → <@&10>/),
    ]);
});

it('explains strict year conditions and treats a legacy base year like the same explicit year', () => {
    const legacy = { baseYear: 2025, rules: [{ ...specific, year: undefined }, everyone] };
    expect(ruleChanges(legacy, saved)).toEqual([]);
    const rules = [
        { ...specific, yearMatch: 'upper' },
        { ...specific, yearMatch: 'lower' },
    ];
    expect(ruleChanges(undefined, { ...saved, rules })).toEqual([
        expect.stringContaining('before 2025'),
        expect.stringContaining('after 2025'),
    ]);
});

it('keeps long rules intact for the attachment and never truncates a role mention in the summary', () => {
    const rows = ['short', 'long'.repeat(800), 'more'];
    expect(summarizeRules(rows)).toEqual({ visible: ['short'], hidden: 2 });
    expect(summarizeRules(rows.slice(1))).toEqual({ visible: [], hidden: 2 });
});
