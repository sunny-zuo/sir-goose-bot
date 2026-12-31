import { readFileSync } from 'node:fs';
import { VerificationDepartmentList, type VerificationImportV2, type VerificationRules } from '#types/Verification';
import { verificationRulesMessage } from '#src/interactions/ruleImport/panel';
import { codeBlock, Collection, Role } from 'discord.js';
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
    const result = parseRuleSet(serializeVerificationRules(stored), roles, stored);
    expect(result).toMatchObject({
        success: true,
        value: {
            rules: { forceRename: true, rules: [{ year: 2023, roles: [student] }], unverified: stored.unverified },
        },
    });
});

it('only imports rule fields, ignoring supplied IDs, server settings and nickname options', () => {
    const text = JSON.stringify({
        ...input,
        guildId: 'other',
        enableVerification: true,
        forceRename: false,
        renameType: 'FULL_NAME',
        rules: [{ ...input.rules[0], roleIds: ['unexpected'], id: 'unexpected' }],
    });
    const result = parseRuleSet(text, roles, stored);
    expect(result).toEqual(parseRuleSet(JSON.stringify(input), roles, stored));
    expect(result).toMatchObject({ success: true, value: { rules: { forceRename: true, rules: [{ roles: [student] }] } } });
});

it('clears unverified roles when the list is omitted or empty without mutating the previous rules', () => {
    const omitted = parseRuleSet(JSON.stringify(input), roles, stored);
    const empty = parseRuleSet(JSON.stringify({ ...input, unverified: { roles: [] } }), roles, stored);
    expect(omitted).toEqual(empty);
    expect(omitted.success).toBe(true);
    if (omitted.success) {
        expect(omitted.value.rules.unverified).toBeUndefined();
        expect([...omitted.value.managed.keys()]).toEqual(['student']);
    }
    expect(stored.unverified?.roles).toEqual([waiting]);
});

it('replaces unverified roles using the same server role lookup as verified rules', () => {
    const text = JSON.stringify({ ...input, unverified: { roles: ['Student'] } });
    const result = parseRuleSet(text, roles, stored);
    expect(result).toMatchObject({ success: true, value: { rules: { unverified: { roles: [student] } } } });
    expect(stored.unverified?.roles).toEqual([waiting]);
});

it('can release roles and configure an unverified-only server', () => {
    const text = JSON.stringify({ v: 2, rules: [], unverified: { roles: ['Waiting'] } });
    const result = parseRuleSet(text, roles, stored);
    expect(result).toMatchObject({ success: true, value: { rules: { rules: [], unverified: { roles: [waiting] } } } });
    if (result.success) expect([...result.value.managed.keys()]).toEqual(['waiting']);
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
    expect(parseRuleSet(text, roles, stored).success).toBe(false);
});

it.each([input, { v: 2, rules: [], unverified: { roles: ['Student'] } }])(
    'refuses ambiguous roles, uneditable roles and @everyone in %j',
    (draft) => {
        const text = JSON.stringify(draft);
        const ambiguous = roles.clone();
        ambiguous.set('duplicate', { ...student, id: 'duplicate', editable: true } as Role);
        expect(parseRuleSet(text, ambiguous).success).toBe(false);
        const inaccessible = roles.clone();
        inaccessible.set('student', { ...student, editable: false } as Role);
        expect(parseRuleSet(text, inaccessible).success).toBe(false);
        const everyone = roles.clone();
        everyone.set('student', { ...student, guild: { id: 'student' }, editable: true } as Role);
        expect(parseRuleSet(text, everyone).success).toBe(false);
    }
);

it('collapses copyable exports and attaches the full file when it would overflow the panel', () => {
    const rule = { ...stored.rules[0], yearMatch: 'all' };
    const verificationRules = { baseYear: -1, rules: Array(51).fill(rule) };
    const json = serializeVerificationRules(verificationRules);
    expect(json.length).toBeLessThanOrEqual(4000);
    const config = { guildId: 'guild', prefix: '$', enableModlog: false, enablePins: false, enableVerification: false, verificationRules };
    const message = verificationRulesMessage(config);
    expect(message.footer[0].toJSON()).toMatchObject({ file: { url: 'attachment://verification-rules.json' } });
    expect(message.files?.[0].attachment.toString()).toBe(json);
    const short = verificationRulesMessage({ ...config, verificationRules: stored });
    expect(short.footer[0].toJSON()).toMatchObject({
        items: [{ components: [{ content: expect.stringContaining(serializeVerificationRules(stored)) }] }],
    });
    expect(short.files).toBeUndefined();
});

it('uses an attachment when the JSON fits on the first page but overflows a later page', () => {
    const rule = { ...stored.rules[0], yearMatch: 'all' };
    const long = { ...rule, department: 'x'.repeat(1100), matchType: 'contains' };
    const verificationRules = { baseYear: -1, rules: [...Array(23).fill(rule), long] };
    const json = serializeVerificationRules(verificationRules);
    const config = { guildId: 'guild', prefix: '$', enableModlog: false, enablePins: false, enableVerification: true, verificationRules };
    const { pages, files } = verificationRulesMessage(config);
    expect(pages[0].toJSON().content.length + codeBlock(json).length).toBeLessThan(4000);
    expect(pages.at(-1)!.toJSON().content.length + codeBlock(json).length).toBeGreaterThan(4000);
    expect(files?.[0].attachment.toString()).toBe(json);
});

it('does not convert a missing legacy year into an explicit -1 on export', () => {
    const legacy = { ...stored, baseYear: -1 };
    const exported = serializeVerificationRules(legacy);
    expect(JSON.parse(exported).rules[0].year).toBeUndefined();
    expect(parseRuleSet(exported, roles).success).toBe(false);
    const explicit = { ...legacy, rules: [{ ...legacy.rules[0], year: -1 }] };
    expect(JSON.parse(serializeVerificationRules(explicit)).rules[0].year).toEqual(-1);
});

it('rejects a malformed year object without trying to coerce it to a number', () => {
    const rule = { ...input.rules[0], yearMatch: 'equal', year: { toString: 'broken' } };
    expect(parseRuleSet(JSON.stringify({ v: 2, rules: [rule] }), roles).success).toBe(false);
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
        expect(parseRuleSet(text, available)).toMatchObject({ success: true });
    }
});
