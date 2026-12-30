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
            error: `The same role name appears multiple times in the roles to be assigned from this rule.`,
        };
    }

    const parsedRoles: RoleData[] = [];
    for (const roleName of roleNames) {
        const matches = guildRoles.filter((role) => role.name === roleName);
        if (matches.size > 1) {
            return { success: false, error: `Multiple roles are named "${roleName}". Give each role a unique name before importing.` };
        }
        const role = matches.first();

        if (!role) {
            return {
                success: false,
                error: `The role "${roleName}" could not be found on this server. Please confirm the role exists, and then try again.`,
            };
        } else if (role.id === role.guild?.id) {
            return { success: false, error: 'The @everyone role cannot be managed by verification.' };
        } else if (!role.editable) {
            return {
                success: false,
                error: `I do not have permission to assign the "${roleName}" role. Make sure I have the ${inlineCode(
                    'Manage Roles'
                )} permission and that my role is placed above all roles that you want to assign.`,
            };
        } else {
            parsedRoles.push({ id: role.id, name: role.name });
        }
    }

    return { success: true, value: parsedRoles };
}
