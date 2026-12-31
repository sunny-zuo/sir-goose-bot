import type { ResultError, ResultSuccess } from '#types/index';
import type { RoleData, VerificationRules } from '#types/Verification';
import type { Identity } from './identity';

const departmentMatches = ['anything', 'exact', 'begins', 'contains'] as const;
const yearMatches = ['all', 'equal', 'upper', 'lower'] as const;

type Rule = {
    readonly department: string;
    readonly matchType: (typeof departmentMatches)[number];
    readonly yearMatch: (typeof yearMatches)[number];
    readonly year: number;
    readonly roleIds: readonly string[];
};

export type RoleRules = {
    readonly rules: readonly Rule[];
    readonly unverifiedRoleIds: readonly string[];
    readonly managed: ReadonlyMap<string, RoleData>;
};

export type RolePlan = {
    readonly selection:
        { kind: 'matched'; ruleIndex: number } | { kind: 'no-match' } | { kind: 'no-verified-rules' } | { kind: 'unverified' };
    readonly desired: readonly string[];
    readonly add: readonly string[];
    readonly remove: readonly string[];
};

export function isDepartmentMatch(value: string): value is Rule['matchType'] {
    return departmentMatches.some((match) => match === value);
}

export function isYearMatch(value: string): value is Rule['yearMatch'] {
    return yearMatches.some((match) => match === value);
}

function hasRoleId(role: RoleData): boolean {
    return typeof role?.id === 'string' && role.id.trim().length > 0;
}

// Repairs and renames need every usable reference, even in a broken ruleset.
// Assignment still requires the entire ruleset to pass prepareRules.
export function configuredRoles(config?: VerificationRules): RoleData[] {
    const rules = Array.isArray(config?.rules) ? config.rules : [];
    const roles = rules.flatMap((rule) => rule?.roles ?? []);
    if (Array.isArray(config?.unverified?.roles)) roles.push(...config.unverified.roles);
    return roles.filter(hasRoleId);
}

type RuleField = 'rules' | 'matchType' | 'yearMatch' | 'roles' | 'department' | 'year' | 'unverified.roles';
export type RuleProblem = ResultError<'no-rules'> | (ResultError<'invalid-rules'> & { field: RuleField; ruleIndex?: number });

function invalid(field: RuleField, ruleIndex?: number): RuleProblem {
    return { success: false, error: 'invalid-rules', field, ruleIndex };
}

function hasInvalidRole(roles: readonly RoleData[]): boolean {
    return !Array.isArray(roles) || !roles.every(hasRoleId);
}

// Validate the entire ruleset before selecting a match. Skipping a broken rule
// could grant a fallback role and revoke the member's existing roles.
export function prepareRules(config?: VerificationRules): ResultSuccess<RoleRules> | RuleProblem {
    if (!config) return { success: false, error: 'no-rules' };
    if (!Array.isArray(config.rules)) return invalid('rules');

    const rules: Rule[] = [];
    for (const [index, rule] of config.rules.entries()) {
        if (!rule || !isDepartmentMatch(rule.matchType)) return invalid('matchType', index);
        if (!isYearMatch(rule.yearMatch)) return invalid('yearMatch', index);
        if (hasInvalidRole(rule.roles) || !rule.roles.length) return invalid('roles', index);
        if (rule.matchType !== 'anything' && (typeof rule.department !== 'string' || !rule.department.trim())) {
            return invalid('department', index);
        }

        const year = rule.year ?? config.baseYear;
        if (rule.yearMatch !== 'all' && (!Number.isInteger(year) || (rule.year == null && year === -1))) return invalid('year', index);
        rules.push({
            matchType: rule.matchType,
            department: rule.matchType === 'anything' ? '' : rule.department.toLowerCase(),
            yearMatch: rule.yearMatch,
            year,
            roleIds: rule.roles.map((role) => role.id),
        });
    }

    // Mongoose can materialize an empty object when this optional section is absent.
    const unverified = config.unverified?.roles === undefined ? [] : config.unverified.roles;
    if (hasInvalidRole(unverified)) return invalid('unverified.roles');
    const managed = new Map(configuredRoles(config).map((role) => [role.id, role]));
    if (!managed.size) return { success: false, error: 'no-rules' };
    return { success: true, value: { rules, managed, unverifiedRoleIds: unverified.map((role) => role.id) } };
}

function matchesYear(year: number, rule: Rule): boolean {
    switch (rule.yearMatch) {
        case 'all':
            return true;
        case 'equal':
            return year === rule.year;
        case 'upper':
            return year < rule.year;
        case 'lower':
            return year > rule.year;
    }
}

function matchesDepartment(department: string, rule: Rule): boolean {
    switch (rule.matchType) {
        case 'anything':
            return true;
        case 'exact':
            return department === rule.department;
        case 'begins':
            return department.startsWith(rule.department);
        case 'contains':
            return department.includes(rule.department);
    }
}

function selectRoles(identity: Identity, rules: RoleRules): Pick<RolePlan, 'selection' | 'desired'> {
    if (identity.kind === 'unverified') {
        return { selection: { kind: 'unverified' }, desired: rules.unverifiedRoleIds };
    }
    if (!rules.rules.length) return { selection: { kind: 'no-verified-rules' }, desired: [] };

    const departments = identity.departments.map((department) => department.toLowerCase());
    const ruleIndex = rules.rules.findIndex(
        (rule) => matchesYear(identity.entranceYear, rule) && departments.some((department) => matchesDepartment(department, rule))
    );
    if (ruleIndex < 0) return { selection: { kind: 'no-match' }, desired: [] };
    return { selection: { kind: 'matched', ruleIndex }, desired: rules.rules[ruleIndex].roleIds };
}

export function calculateRolePlan({
    identity,
    rules,
    currentRoleIds,
    unverifiedMode,
}: {
    identity: Identity;
    rules: RoleRules;
    currentRoleIds: ReadonlySet<string>;
    unverifiedMode: 'reconcile' | 'add-only';
}): RolePlan {
    const selected = selectRoles(identity, rules);
    const desiredIds = new Set(selected.desired);
    const desired = [...desiredIds];
    // Admin syncs cannot distinguish manual verification from stale access.
    // An explicit override revocation still uses the individual removal policy.
    const addOnly = unverifiedMode === 'add-only' && identity.kind === 'unverified';
    return {
        selection: selected.selection,
        desired,
        add: desired.filter((id) => !currentRoleIds.has(id)),
        remove: addOnly ? [] : [...currentRoleIds].filter((id) => rules.managed.has(id) && !desiredIds.has(id)),
    };
}
