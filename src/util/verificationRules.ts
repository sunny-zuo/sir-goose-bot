import { Collection, Role, Snowflake } from 'discord.js';
import { isDepartmentMatch, isYearMatch, prepareRules, RoleRules } from '#src/verification/roles';
import { VerificationRuleImportV2, VerificationRules, VerificationImportV2, VerificationRule } from '#types/Verification';
import { Result } from '#types/index';
import { parseRoles } from './verificationRoles';

export function serializeVerificationRules(verificationRules: VerificationRules | undefined): string {
    // A new server can already have two empty lists from the Mongoose schema.
    const unverified = verificationRules?.unverified?.roles;
    if (!verificationRules || (!verificationRules.rules.length && !unverified?.length)) {
        return '';
    }

    const baseYear = verificationRules.baseYear === -1 ? undefined : verificationRules.baseYear;
    const serializedRules: VerificationRuleImportV2[] = [];

    for (const rule of verificationRules.rules) {
        const serializedRule: VerificationRuleImportV2 = {
            roles: rule.roles.map((role) => role.name),
            department: rule.department,
            match: rule.matchType,
            yearMatch: rule.yearMatch,
            year: rule.year ?? (rule.yearMatch === 'all' ? undefined : baseYear),
        };

        serializedRules.push(serializedRule);
    }

    const exportData: VerificationImportV2 = { v: 2, rules: serializedRules };

    if (unverified?.length) exportData.unverified = { roles: unverified.map((role) => role.name) };

    return JSON.stringify(exportData);
}

/**
 * Parse an imported rule into a VerificationRule object
 * @param rule the raw, imported rule to parse
 * @returns the parsed rule if successful, otherwise a user readable error message
 */
export function parseRule(
    importedRule: VerificationRuleImportV2,
    guildRoles: Collection<Snowflake, Role>
): Result<VerificationRule, string> {
    const copyPasteNote = 'Please ensure you are copy and pasting correctly from the [rule creation tool](https://sebot.sunnyzuo.com/).';

    if (!Array.isArray(importedRule?.roles) || importedRule.roles.length === 0) {
        return { success: false, error: `No roles to be assigned are specified for this rule. ${copyPasteNote}` };
    } else if (
        !importedRule.department ||
        !['string', 'number'].includes(typeof importedRule.department) ||
        !String(importedRule.department).trim()
    ) {
        return { success: false, error: `The department to match with is missing from this rule. ${copyPasteNote}` };
    } else if (!importedRule.match || !isDepartmentMatch(importedRule.match)) {
        return { success: false, error: `The specified department match type is invalid. ${copyPasteNote}` };
    } else if (!importedRule.yearMatch || !isYearMatch(importedRule.yearMatch)) {
        return { success: false, error: `The specified year match type is invalid. ${copyPasteNote}` };
    }

    const roleParseResult = parseRoles(importedRule.roles, guildRoles);
    if (!roleParseResult.success) return roleParseResult;

    const parsedRule: VerificationRule = {
        roles: roleParseResult.value,
        department: String(importedRule.department),
        matchType: String(importedRule.match),
        yearMatch: String(importedRule.yearMatch),
    };

    if (importedRule.yearMatch !== 'all') {
        const year: unknown = importedRule.year;
        const numYear = typeof year === 'number' || (typeof year === 'string' && year.trim()) ? Number(year) : NaN;
        if (!Number.isFinite(numYear)) {
            return {
                success: false,
                error: `The specified year to match is not a valid number. ${copyPasteNote}`,
            };
        } else if (!Number.isInteger(numYear)) {
            return {
                success: false,
                error: `The specified year to match is not an integer. ${copyPasteNote}`,
            };
        } else {
            parsedRule.year = numYear;
        }
    }

    return { success: true, value: parsedRule };
}

export function parseRuleSet(
    text: string,
    guildRoles: Collection<Snowflake, Role>,
    allowUnverified: boolean,
    existing?: VerificationRules
): Result<{ rules: VerificationRules; managed: RoleRules['managed'] }, string> {
    let imported: VerificationImportV2;
    const invalid = { success: false, error: 'Paste a valid version 2 ruleset from the verification rule builder.' } as const;
    try {
        imported = JSON.parse(text);
    } catch {
        return invalid;
    }
    if (imported?.v !== 2 || !Array.isArray(imported.rules)) return invalid;
    if (imported.unverified !== undefined && !Array.isArray(imported.unverified?.roles)) return invalid;
    if (!imported.rules.length && !imported.unverified?.roles.length) return invalid;

    const rules: VerificationRules = {
        baseYear: -1,
        renameType: existing?.renameType,
        forceRename: existing?.forceRename,
        rules: [],
    };
    for (const [index, rule] of imported.rules.entries()) {
        const result = parseRule(rule, guildRoles);
        if (!result.success) return { success: false, error: `Rule #${index + 1}: ${result.error}` };
        rules.rules.push(result.value);
    }

    // Import the whole draft. The bot's compact export omits empty lists.
    const names = imported.unverified?.roles ?? [];
    if (!allowUnverified) {
        const previous = existing?.unverified?.roles ?? [];
        if (names.length !== previous.length || names.some((name, index) => name !== previous[index].name)) {
            return { success: false, error: 'Unverified role editing is unavailable. Your existing rules have been preserved.' };
        }
        if (previous.length) rules.unverified = { roles: previous.map(({ id, name }) => ({ id, name })) };
    } else if (names.length) {
        const parsed = parseRoles(names, guildRoles);
        if (!parsed.success) return { success: false, error: `I couldn’t save the unverified roles. ${parsed.error}` };
        rules.unverified = { roles: parsed.value };
    }

    const prepared = prepareRules(rules);
    if (!prepared.success) return invalid;
    return { success: true, value: { rules, managed: prepared.value.managed } };
}
