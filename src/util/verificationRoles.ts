import { Result } from '#types/index';
import { RoleData } from '#types/Verification';
import { Collection, inlineCode, Role, Snowflake } from 'discord.js';

/**
 * Parse an imported list of role names into a list of RoleData objects
 * @param rawRoleNames the raw role names to parse from the rule creation tool
 * @param guildRoles the roles available on the guild that the rule is being created for
 * @returns
 */
export function parseRoles(rawRoleNames: string[], guildRoles: Collection<Snowflake, Role>): Result<RoleData[], string> {
    if (!Array.isArray(rawRoleNames) || rawRoleNames.some((name) => typeof name !== 'string' || !name.trim())) {
        return { success: false, error: 'Every role needs a non-empty name.' };
    }
    const roleNames = new Set(rawRoleNames.map((name) => name.trim()));
    if (roleNames.size !== rawRoleNames.length) {
        return {
            success: false,
            error: 'List each role only once.',
        };
    }

    const parsedRoles: RoleData[] = [];
    for (const roleName of roleNames) {
        if (roleName.length > 100 || /[\r\n]/u.test(roleName)) {
            return { success: false, error: 'Use an exact Discord role name (up to 100 characters).' };
        }
        const matches = guildRoles.filter((role) => role.name === roleName);
        if (matches.size > 1) {
            return {
                success: false,
                error: `Multiple roles are named ${inlineCode(roleName)}. Give each role a unique name before importing.`,
            };
        }
        const role = matches.first();

        if (!role) {
            return {
                success: false,
                error: `I couldn’t find ${inlineCode(roleName)}. Create it in Discord or check its spelling.`,
            };
        } else if (role.id === role.guild?.id) {
            return { success: false, error: 'The @everyone role cannot be managed by verification.' };
        } else if (!role.editable) {
            return {
                success: false,
                error: `I can’t assign ${inlineCode(roleName)}. Check **Manage Roles** and move Sir Goose above this role.`,
            };
        } else {
            parsedRoles.push({ id: role.id, name: role.name });
        }
    }

    return { success: true, value: parsedRoles };
}
