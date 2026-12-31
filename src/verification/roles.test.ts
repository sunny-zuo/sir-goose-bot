import type { VerificationRule, VerificationRules } from '#types/Verification';
import { bigSERules } from '#util/__tests__/testData/sampleRules';
import { Identity } from './identity';
import { calculateRolePlan, configuredRoles, prepareRules } from './roles';

const role = (id: string) => ({ id, name: id });
const se: Identity = { kind: 'verified', departments: ['VPA/Software Engineering'], entranceYear: 2023 };
const unverified: Identity = { kind: 'unverified' };
const anyRule: VerificationRule = { matchType: 'anything', department: 'any', yearMatch: 'all', roles: [role('verified')] };
const config: VerificationRules = {
    baseYear: 2023,
    rules: [
        { ...anyRule, matchType: 'begins', department: 'vpa/', roles: [role('verified'), role('se')] },
        { ...anyRule, matchType: 'exact', department: 'CS', roles: [role('verified'), role('cs')] },
    ],
    unverified: { roles: [role('waiting')] },
};

function plan(identity: Identity, current: readonly string[] = [], input = config, unverifiedMode: 'reconcile' | 'add-only' = 'reconcile') {
    const rules = prepareRules(input);
    if (!rules.success) throw new Error(rules.error);
    return calculateRolePlan({ identity, rules: rules.value, currentRoleIds: new Set(current), unverifiedMode });
}

it('keeps usable role references for repairs without accepting an invalid ruleset for assignment', () => {
    const broken = {
        ...config,
        rules: [anyRule, null, { ...anyRule, roles: [null, role(''), role('other')] }],
    } as unknown as VerificationRules;
    expect(configuredRoles(broken)).toEqual([role('verified'), role('other'), role('waiting')]);
    expect(prepareRules(broken)).toMatchObject({ success: false, error: 'invalid-rules' });
    expect(configuredRoles({ ...broken, rules: {} } as VerificationRules)).toEqual([role('waiting')]);
});

describe('rule selection', () => {
    it.each([
        ['exact', 'vPa/SOFTWARE engineering', true],
        ['exact', 'Software Engineering', false],
        ['begins', 'Vpa/', true],
        ['begins', 'Software', false],
        ['contains', 'WARE enG', true],
        ['contains', 'CS', false],
        ['anything', 'any', true],
    ] as const)('matches %s against %s', (matchType, department, matched) => {
        const rules = [{ ...anyRule, matchType, department }];
        expect(plan(se, [], { baseYear: 2020, rules }).desired).toEqual(matched ? ['verified'] : []);
    });

    it.each([
        ['equal', [false, true, false]],
        ['upper', [true, false, false]],
        ['lower', [false, false, true]],
        ['all', [true, true, true]],
    ] as const)('uses strict %s comparisons with the legacy base year', (yearMatch, expected) => {
        const rules = [{ ...anyRule, yearMatch }];
        expect(
            [2022, 2023, 2024].map(
                (entranceYear) => plan({ ...se, entranceYear }, [], { rules, baseYear: 2023 }).selection.kind === 'matched'
            )
        ).toEqual(expected);
    });

    it('matches the first applicable rule across all departments, with rule years taking precedence', () => {
        const rules = bigSERules.map((rule) => ({ ...rule, matchType: rule.match, roles: rule.roles.map(role) }));
        const input = { rules, baseYear: 2020 };
        expect(plan(se, [], input)).toMatchObject({ selection: { kind: 'matched', ruleIndex: 8 }, desired: ['SE', 'SE 2028'] });
        expect(plan({ ...se, entranceYear: 2019, departments: [...se.departments, 'CUSTOM/SE'] }, [], input).desired).toEqual([
            'Alumn',
            'SE 2024',
        ]);
        expect(plan({ ...se, departments: ['CS'] }, [], input).desired).toEqual(['Non-SE']);
    });

    it('distinguishes a verified non-match from an unverified member', () => {
        const input = ['waiting', 'verified', 'se'];
        expect(plan({ ...se, departments: ['Arts'] }, input)).toEqual({
            selection: { kind: 'no-match' },
            desired: [],
            add: [],
            remove: input,
        });
        expect(plan(unverified, input)).toEqual({
            selection: { kind: 'unverified' },
            desired: ['waiting'],
            add: [],
            remove: ['verified', 'se'],
        });
    });

    it('supports rulesets that only assign unverified roles', () => {
        const onlyWaiting = { ...config, rules: [] };
        expect(plan(se, ['waiting'], onlyWaiting)).toMatchObject({
            selection: { kind: 'no-verified-rules' },
            desired: [],
            remove: ['waiting'],
        });
        expect(plan(unverified, [], onlyWaiting).add).toEqual(['waiting']);
    });

    it.each<[Partial<VerificationRule>, string]>([
        [{ yearMatch: 'exact' }, 'yearMatch'],
        [{ matchType: 'other' }, 'matchType'],
        [{ roles: [] }, 'roles'],
        [{ yearMatch: 'equal' }, 'year'],
        [{ roles: [role('')] }, 'roles'],
        [{ roles: [role('  ')] }, 'roles'],
        [{ matchType: 'exact', department: ' ' }, 'department'],
    ])('identifies the invalid field in a later rule before computing removals (%#)', (bad, field) => {
        const rules = [anyRule, { ...anyRule, ...bad }];
        expect(prepareRules({ baseYear: -1, rules })).toEqual({ success: false, error: 'invalid-rules', ruleIndex: 1, field });
    });

    it('points an invalid unverified role at the separate unverified section', () => {
        expect(prepareRules({ ...config, unverified: { roles: [role('')] } })).toMatchObject({
            success: false,
            error: 'invalid-rules',
            field: 'unverified.roles',
        });
    });

    it('treats an absent or empty ruleset as unavailable', () => {
        expect(prepareRules()).toEqual({ success: false, error: 'no-rules' });
        expect(prepareRules({ ...config, rules: [], unverified: { roles: [] } })).toEqual({ success: false, error: 'no-rules' });
    });
});

describe('role reconciliation', () => {
    it('only adds missing unverified roles during admin sync, even for a member with a manually assigned verified role', () => {
        const input = { ...config, unverified: { roles: [role('shared'), role('waiting')] } };
        const current = ['verified', 'se', 'shared', 'moderator'];
        expect(plan(unverified, current, input, 'add-only')).toEqual({
            selection: { kind: 'unverified' },
            desired: ['shared', 'waiting'],
            add: ['waiting'],
            remove: [],
        });
        expect(plan(unverified, current, input).remove).toEqual(['verified', 'se']);
    });

    it('still removes stale roles from verified members during admin sync, including when no rule matches', () => {
        const current = ['waiting', 'verified', 'cs', 'manual'];
        for (const identity of [se, { ...se, departments: ['Arts'] }]) {
            expect(plan(identity, current, config, 'add-only')).toEqual(plan(identity, current));
        }
    });

    it('keeps shared and unrelated roles, removes stale grants and adds only missing roles', () => {
        expect(plan(se, ['verified', 'cs', 'waiting', 'moderator'])).toEqual({
            selection: { kind: 'matched', ruleIndex: 0 },
            desired: ['verified', 'se'],
            add: ['se'],
            remove: ['cs', 'waiting'],
        });
    });

    it('removes managed roles after losing eligibility even without an unverified role', () => {
        expect(plan(unverified, ['se', 'verified', 'moderator'], { ...config, unverified: undefined }).remove).toEqual(['se', 'verified']);
    });

    it('releases roles when their last reference disappears', () => {
        expect(plan(se, ['cs'], { ...config, rules: [config.rules[0]] }).remove).toEqual([]);
    });

    it('deduplicates role IDs', () => {
        const rules = [{ ...anyRule, roles: [role('one'), role('one')] }];
        expect(plan(se, [], { ...config, rules })).toMatchObject({ desired: ['one'], add: ['one'] });
    });

    it('converges after one sync for every subset of managed and unrelated roles', () => {
        const ids = ['verified', 'se', 'cs', 'waiting', 'manual'];
        for (const identity of [se, unverified, { ...se, departments: ['Arts'] }]) {
            for (let mask = 0; mask < 2 ** ids.length; mask++) {
                const before = ids.filter((_, index) => mask & (1 << index));
                const result = plan(identity, before);
                const after = before.filter((id) => !result.remove.includes(id)).concat(result.add);
                expect(result.add.some((id) => result.remove.includes(id))).toBe(false);
                expect(after.includes('manual')).toBe(before.includes('manual'));
                expect(plan(identity, after)).toEqual({ ...result, add: [], remove: [] });
            }
        }
    });
});
