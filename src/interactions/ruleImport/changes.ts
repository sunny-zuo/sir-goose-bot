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
    return { match, condition, grants, text: `${condition} → ${grants}`, key: JSON.stringify([match, rule.roles?.map((role) => role.id)]) };
}

// Compare positions because the first match wins. Trim an unchanged tail so
// inserting a rule near the top doesn't report every later rule as edited.
export function ruleChanges(current: VerificationRules | undefined, draft: VerificationRules) {
    const before = current?.rules?.map((rule) => row(rule, current.baseYear)) ?? [];
    const after = draft.rules.map((rule) => row(rule, draft.baseYear));
    const changes: string[] = [];
    const updating = before.length > 0 || !!current?.unverified?.roles?.length;
    const unverified = roles(current?.unverified?.roles);
    const next = roles(draft.unverified?.roles);
    if (unverified !== next) {
        const was = current?.unverified?.roles?.length ? `${unverified} → ` : '';
        changes.push(`**Unverified roles**  ${was}${next}`);
    }

    while (before.length && after.length && before.at(-1)?.key === after.at(-1)?.key) {
        before.pop();
        after.pop();
    }
    const previous = new Map(before.map((old, index) => [old.key, index + 1]));
    const proposed = new Set(after.map((rule) => rule.key));
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
        const old = before[i];
        const rule = after[i];
        const number = `**#${i + 1}**`;
        if (!rule) changes.push(`**Removed #${i + 1}**  ${old.text}`);
        else if (!old) changes.push(updating ? `**Added #${i + 1}**  ${rule.text}` : `${number}  ${rule.text}`);
        else if (old.key !== rule.key) {
            const was = previous.get(rule.key);
            if (was && proposed.has(old.key)) changes.push(`${number}  ${rule.text}  (was #${was})`);
            else if (old.match === rule.match) changes.push(`${number}  ${rule.condition} · ${old.grants} → ${rule.grants}`);
            else changes.push(`${number}  ${rule.text}\nPreviously  ${old.text}`);
        }
    }
    return changes;
}

// Reserve room for the member preview and any released roles. Never cut off a rule mid-line.
export function summarizeRules(rows: string[]) {
    const visible: string[] = [];
    for (const row of rows) {
        if (visible.length === 6 || visible.join('\n').length + row.length > 1400) break;
        visible.push(row);
    }
    return { visible, hidden: rows.length - visible.length };
}
