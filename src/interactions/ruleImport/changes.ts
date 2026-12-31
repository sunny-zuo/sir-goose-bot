import { inlineCode, roleMention } from 'discord.js';
import type { RoleData, VerificationRule, VerificationRules } from '#types/Verification';

function roles(list: readonly RoleData[] = []) {
    return list.map(({ id }) => roleMention(id)).join(', ') || 'None';
}

function row(rule: VerificationRule, baseYear: number) {
    const department = rule.matchType === 'anything' ? '' : rule.department;
    const year = rule.yearMatch === 'all' ? undefined : (rule.year ?? (baseYear === -1 ? undefined : baseYear));
    const parts: string[] = [];
    if (department) {
        const code = inlineCode(String(department).replace(/[\r\n`]/g, ' '));
        if (rule.matchType === 'begins') parts.push(`Department starts with ${code}`);
        else if (rule.matchType === 'contains') parts.push(`Department contains ${code}`);
        else parts.push(code);
    }
    if (rule.yearMatch !== 'all') {
        const when = rule.yearMatch === 'upper' ? 'before' : rule.yearMatch === 'lower' ? 'after' : 'in';
        parts.push(year === undefined ? 'Missing start year' : `Started ${when} ${year}`);
    }
    const condition = parts.join(' · ') || 'Any verified member';
    const grants = roles(rule.roles);
    // Compare the saved values, not their Markdown or Mongoose subdocument IDs.
    const match = JSON.stringify([rule.matchType, department, rule.yearMatch, year]);
    return {
        match,
        condition,
        grants,
        text: `${condition}\n↳ ${grants}`,
        key: JSON.stringify([match, rule.roles?.map((role) => role.id)]),
    };
}

// Compare positions because the first match wins. Trim an unchanged tail so
// inserting a rule near the top doesn't report every later rule as edited.
export function ruleChanges(current: VerificationRules | undefined, draft: VerificationRules) {
    const before = current?.rules?.map((rule) => row(rule, current.baseYear)) ?? [];
    const after = draft.rules.map((rule) => row(rule, draft.baseYear));
    const changes: { label: string; detail: string }[] = [];
    const updating = before.length > 0 || !!current?.unverified?.roles?.length;
    const oldRoles = roles(current?.unverified?.roles);
    const newRoles = roles(draft.unverified?.roles);
    let unverified = '';
    if (oldRoles !== newRoles) unverified = current?.unverified?.roles?.length ? `${oldRoles} → ${newRoles}` : newRoles;

    while (before.length && after.length && before.at(-1)?.key === after.at(-1)?.key) {
        before.pop();
        after.pop();
    }
    const previous = new Map(before.map((old, index) => [old.key, index + 1]));
    const proposed = new Set(after.map((rule) => rule.key));
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
        const old = before[i];
        const rule = after[i];
        const number = `#${i + 1}`;
        if (!rule) changes.push({ label: `Removed ${number}`, detail: old.text });
        else if (!old) changes.push({ label: updating ? `Added ${number}` : number, detail: rule.text });
        else if (old.key !== rule.key) {
            const was = previous.get(rule.key);
            if (was && proposed.has(old.key)) changes.push({ label: `${number} (was #${was})`, detail: rule.text });
            else if (old.match === rule.match) {
                changes.push({ label: number, detail: `${rule.condition}\n↳ ${old.grants} → ${rule.grants}` });
            } else {
                const prior = old.grants === rule.grants ? old.condition : old.text;
                changes.push({ label: number, detail: `${rule.text}\nPreviously  ${prior}` });
            }
        }
    }
    return { changes, unverified };
}
