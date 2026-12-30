import type { Role } from 'discord.js';
import type { GuildConfig } from '#models/guildConfig.model';
import type { ResultError, ResultSuccess } from '#types/index';
import type { RoleData } from '#types/Verification';
import { configuredRoles, prepareRules, RoleRules, RuleProblem } from '#src/verification/roles';

export type GuildRuleProblem =
    | RuleProblem
    | ResultError<'disabled'>
    | (ResultError<'unmanageable-roles'> & { missing: RoleData[]; restricted: string[] });

// These servers already grant their own Unverified role. Keep the removal on
// verification until both have migrated to the unverified role setting.
const removeOnVerification = new Map([
    ['767143197813112833', '865768247366385664'], // UWaterloo WiE
    ['798546372038098984', '800477641978806334'], // Co-op Connection
]);

// A removed rule only releases a live role that verification will no longer touch.
export function releasedRoles(previous: GuildConfig | null, next: RoleRules['managed'], available: ReadonlyMap<string, Role>): RoleData[] {
    if (!previous) return [];
    const before = configuredRoles(previous.verificationRules);
    const legacyId = removeOnVerification.get(previous.guildId);
    const released = before.filter(({ id }) => id !== legacyId && available.has(id) && !next.has(id));
    return [...new Map(released.map((role) => [role.id, role])).values()];
}

export function guildRoleRules(
    config: GuildConfig,
    available: ReadonlyMap<string, Role>,
    { cleanup = [], unverified = false }: { cleanup?: readonly RoleData[]; unverified?: boolean } = {}
): ResultSuccess<RoleRules> | GuildRuleProblem {
    if (!config.enableVerification) return { success: false, error: 'disabled' };
    const prepared = prepareRules(config.verificationRules);
    if (!prepared.success) return prepared;

    const managed = new Map(prepared.value.managed);
    for (const role of cleanup) managed.set(role.id, role);
    const legacyId = removeOnVerification.get(config.guildId);
    const legacy = legacyId && !unverified ? available.get(legacyId) : undefined;
    if (legacy) managed.set(legacy.id, { id: legacy.id, name: legacy.name });

    const missing: RoleData[] = [];
    const restricted: string[] = [];
    for (const { id, name } of managed.values()) {
        const role = available.get(id);
        if (!role) missing.push({ id, name });
        else if (id === config.guildId || !role.editable) restricted.push(id);
    }
    if (missing.length || restricted.length) return { success: false, error: 'unmanageable-roles', missing, restricted };

    const { rules, unverifiedRoleIds } = prepared.value;
    return {
        success: true,
        value: {
            rules: legacy ? rules.map((rule) => ({ ...rule, roleIds: rule.roleIds.filter((id) => id !== legacy.id) })) : rules,
            unverifiedRoleIds,
            managed,
        },
    };
}
