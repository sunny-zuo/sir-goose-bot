import { ruleChanges } from './changes';
import { rulePages } from './pages';

const student = { id: '10', name: 'Verified' };
const engineering = { id: '11', name: 'Engineering' };
const everyone = { department: 'any', matchType: 'anything', yearMatch: 'all', roles: [student] };
const specific = { ...everyone, department: 'ENG/', matchType: 'begins', yearMatch: 'equal', year: 2025, roles: [engineering] };
const saved = { baseYear: -1, rules: [specific, everyone] };

it('shows only the inserted or removed rule when the following rules shift together', () => {
    const withExtra = { ...saved, rules: [specific, { ...specific, year: 2026 }, everyone] };
    const added = ruleChanges(saved, withExtra);
    const removed = ruleChanges(withExtra, saved);
    expect(added.changes).toEqual([{ label: 'Added #2', detail: expect.stringMatching(/2026\n↳ <@&11>/) }]);
    expect(removed.changes).toEqual([{ label: 'Removed #2', detail: added.changes[0].detail }]);
});

it('distinguishes an edited grant from clearing unverified roles', () => {
    const previous = { ...saved, unverified: { roles: [student] } };
    const next = { ...saved, rules: [{ ...specific, roles: [student] }, everyone] };
    expect(ruleChanges(previous, next)).toEqual({
        unverified: '<@&10> → None',
        changes: [{ label: '#1', detail: expect.stringContaining('<@&11> → <@&10>') }],
    });
});

it('explains strict year conditions and treats a legacy base year like the same explicit year', () => {
    const legacy = { baseYear: 2025, rules: [{ ...specific, year: undefined }, everyone] };
    expect(ruleChanges(legacy, saved)).toEqual({ changes: [], unverified: '' });
    const rules = [
        { ...specific, yearMatch: 'upper' },
        { ...specific, yearMatch: 'lower' },
    ];
    expect(ruleChanges(undefined, { ...saved, rules }).changes.map((change) => change.detail)).toEqual([
        expect.stringContaining('before 2025'),
        expect.stringContaining('after 2025'),
    ]);
});

it('keeps every rule together and in order across pages, including a short last page', () => {
    const rules = Array.from({ length: 43 }, (_, i) => ({ ...specific, year: 1980 + i }));
    const { pages, overflow } = rulePages(ruleChanges(undefined, { ...saved, rules, unverified: { roles: [student] } }), 'rules');
    expect(overflow).toBe(false);
    expect(pages).toHaveLength(9);
    expect(pages[8]).toContain('Page 9 of 9');
    expect(pages[8]).toContain('43 rules');
    expect(pages.every((page) => page.includes('**Unverified roles**  <@&10>'))).toBe(true);
    const labels = pages.flatMap((page) => page.match(/#\d+/g) ?? []);
    expect(labels).toEqual(rules.map((_, index) => `#${index + 1}`));
});

it('starts a new page at the character limit and links to the file for oversized entries only', () => {
    const changes = [800, 800, 1500, 12].map((length, i) => ({ label: `#${i + 1}`, detail: 'a'.repeat(length) + ' <@&10>' }));
    const { pages, overflow } = rulePages({ changes, unverified: '' }, 'rule changes');
    expect(overflow).toBe(true);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain(changes[0].detail);
    expect(pages[1]).toContain(changes[1].detail);
    expect(pages[1]).toContain('**#3**  See the attached file.');
    expect(pages[1]).toContain('**#4**  aaaaaaaaaaaa <@&10>');
});
