import { readFileSync } from 'node:fs';
import { VerificationDepartmentList, type VerificationImportV2 } from '#types/Verification';
import { verificationRulesMessage } from '../roleMessages';
import { Collection, Role } from 'discord.js';
import type { VerificationRules } from '#types/Verification';
import { parseRuleSet, serializeVerificationRules } from '../verificationRules';

const student = { id: 'student', name: 'Student' };
const waiting = { id: 'waiting', name: 'Waiting' };
const roles = new Collection<string, Role>([student, waiting].map((role) => [role.id, { ...role, editable: true } as Role]));
const stored: VerificationRules = {
    baseYear: 2023,
    forceRename: true,
    rules: [{ roles: [student], department: 'any', matchType: 'anything', yearMatch: 'equal' }],
    unverified: { roles: [waiting] },
};
const input = { v: 2, rules: [{ roles: ['Student'], department: 'any', match: 'anything', yearMatch: 'all' }] };

it('round-trips a legacy base year and unverified role without clearing nickname settings', () => {
    const result = parseRuleSet(serializeVerificationRules(stored), roles, false, stored);
    expect(result).toMatchObject({
        success: true,
        value: {
            rules: { forceRename: true, rules: [{ year: 2023, roles: [student] }], unverified: stored.unverified },
        },
    });
});

it('treats an omitted unverified section as an empty list, just like the builder', () => {
    const without = parseRuleSet(JSON.stringify(input), roles, true, stored);
    const empty = parseRuleSet(JSON.stringify({ ...input, unverified: { roles: [] } }), roles, true, stored);
    expect(without).toEqual(empty);
    expect(parseRuleSet(JSON.stringify(input), roles, false, stored).success).toBe(false);
    expect(stored.unverified?.roles).toEqual([waiting]);
});

it('requires editing permission to clear or change unverified roles', () => {
    const clear = JSON.stringify({ ...input, unverified: { roles: [] } });
    const edit = JSON.stringify({ ...input, unverified: { roles: ['Student'] } });
    expect(parseRuleSet(edit, roles, false, stored).success).toBe(false);
    expect(parseRuleSet(clear, roles, false, stored).success).toBe(false);
    const result = parseRuleSet(clear, roles, true, stored);
    expect(result.success).toBe(true);
    if (result.success) {
        expect(result.value.rules.unverified).toBeUndefined();
        expect([...result.value.managed.keys()]).toEqual(['student']);
    }
    expect(stored.unverified?.roles).toEqual([waiting]);
});

it('can release roles and configure an unverified-only server when editing is enabled', () => {
    const text = JSON.stringify({ v: 2, rules: [], unverified: { roles: ['Waiting'] } });
    const result = parseRuleSet(text, roles, true, stored);
    expect(result).toMatchObject({ success: true, value: { rules: { rules: [], unverified: { roles: [waiting] } } } });
    if (result.success) expect([...result.value.managed.keys()]).toEqual(['waiting']);
    expect(parseRuleSet(text, roles, false).success).toBe(false);
});

it.each([
    'bad json',
    'null',
    '{"v":2,"rules":[null]}',
    '{"v":2,"rules":[]}',
    JSON.stringify({ ...input, unverified: { roles: 'Waiting' } }),
    JSON.stringify({ ...input, unverified: { roles: [null] } }),
    JSON.stringify({ ...input, rules: [...input.rules, { ...input.rules[0], roles: ['Missing'] }] }),
])('rejects invalid import %s before making it active', (text) => {
    expect(parseRuleSet(text, roles, true, stored).success).toBe(false);
});

it('refuses ambiguous role names, uneditable roles and @everyone', () => {
    const text = JSON.stringify(input);
    const ambiguous = roles.clone();
    ambiguous.set('duplicate', { ...student, id: 'duplicate', editable: true } as Role);
    expect(parseRuleSet(text, ambiguous, true).success).toBe(false);
    const inaccessible = roles.clone();
    inaccessible.set('student', { ...student, editable: false } as Role);
    expect(parseRuleSet(text, inaccessible, true).success).toBe(false);
    const everyone = roles.clone();
    everyone.set('student', { ...student, guild: { id: 'student' }, editable: true } as Role);
    expect(parseRuleSet(text, everyone, true).success).toBe(false);
});

it('keeps the full JSON available even if a valid modal submission would overflow a Discord embed', () => {
    const rule = { ...stored.rules[0], yearMatch: 'all' };
    const verificationRules = { baseYear: -1, rules: Array(51).fill(rule) };
    const json = serializeVerificationRules(verificationRules);
    expect(json.length).toBeLessThanOrEqual(4000);
    const config = { guildId: 'guild', prefix: '$', enableModlog: false, enablePins: false, enableVerification: false, verificationRules };
    const message = verificationRulesMessage(config);
    expect(message.embeds[0].toJSON().description).toContain('attached');
    expect(message.files?.[0].attachment.toString()).toBe(json);
    const short = verificationRulesMessage({ ...config, verificationRules: stored });
    expect(short.embeds[0].toJSON().description).toContain(serializeVerificationRules(stored));
    expect(short.files).toBeUndefined();
});

it('does not convert a missing legacy year into an explicit -1 on export', () => {
    const legacy = { ...stored, baseYear: -1 };
    const exported = serializeVerificationRules(legacy);
    expect(JSON.parse(exported).rules[0].year).toBeUndefined();
    expect(parseRuleSet(exported, roles, true).success).toBe(false);
    const explicit = { ...legacy, rules: [{ ...legacy.rules[0], year: -1 }] };
    expect(JSON.parse(serializeVerificationRules(explicit)).rules[0].year).toEqual(-1);
});

it('rejects a malformed year object without trying to coerce it to a number', () => {
    const rule = { ...input.rules[0], yearMatch: 'equal', year: { toString: 'broken' } };
    expect(parseRuleSet(JSON.stringify({ v: 2, rules: [rule] }), roles, true).success).toBe(false);
});

it('includes every bot department and importable examples in the bundled guide', () => {
    const guide = readFileSync('src/web/public/llms.txt', 'utf8');
    for (const { name } of VerificationDepartmentList) expect(guide).toContain(`- ${name} — `);
    const examples = guide.split(/\r?\n/).filter((line) => line.startsWith('{'));
    expect(examples.length).toBeGreaterThan(0);
    for (const text of examples) {
        const draft = JSON.parse(text) as VerificationImportV2;
        const names = [...draft.rules.flatMap((rule) => rule.roles), ...(draft.unverified?.roles ?? [])];
        const available = new Collection<string, Role>(names.map((name) => [name, { id: name, name, editable: true } as Role]));
        expect(text.length).toBeLessThanOrEqual(4000);
        expect(parseRuleSet(text, available, true)).toMatchObject({ success: true });
    }
});
