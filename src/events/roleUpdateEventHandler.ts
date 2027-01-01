import { configuredRoles } from '#src/verification/roles';
import Client from '#src/Client';
import { Role, inlineCode } from 'discord.js';
import { Modlog } from '#util/modlog';
import GuildConfigModel from '#models/guildConfig.model';
import { refreshRolePosts } from '#src/interactions/buttonRoles/posts';
import { logger } from '#util/logger';
import { RoleCreateEventHandler } from './roleCreateEventHandler';

export class RoleUpdateEventHandler {
    readonly eventName = 'roleUpdate';

    constructor(readonly client: Client) {}

    async execute(oldRole: Role, newRole: Role): Promise<void> {
        await this.updateVerificationRules(oldRole, newRole);
        await this.checkPseudoNewRoleCreation(oldRole, newRole);
        if (oldRole.name !== newRole.name) await refreshRolePosts(newRole, 'rename');
    }

    async updateVerificationRules(oldRole: Role, newRole: Role): Promise<void> {
        // skip verification rule update checks if the role is newly created or if no name changes occured
        if (oldRole.name === newRole.name || oldRole.name === 'new role' || newRole.name === 'new role') {
            return;
        }

        const guild = newRole.guild;
        const config = await GuildConfigModel.findOne({ guildId: guild.id });
        if (!config || !config.enableVerification) return;

        const matches = configuredRoles(config.verificationRules).filter((role) => role.id === oldRole.id);
        if (matches.length) {
            for (const role of matches) role.name = newRole.name;
            logger.info(
                {
                    event: { name: this.eventName },
                    role: { id: newRole.id, oldName: oldRole.name, newName: newRole.name },
                    guild: { id: guild.id },
                },
                'Automatically updating renamed role in verification rules'
            );

            await config.save();
            await Modlog.logInfoMessage(
                guild,
                'Verification Role Updated',
                `The role ${inlineCode(oldRole.name)} is used for verification, and was renamed to ${inlineCode(
                    newRole.name
                )}. The server's verification rules have automatically updated to reflect this change.`,
                'Green'
            );
        }
    }

    async checkPseudoNewRoleCreation(oldRole: Role, newRole: Role): Promise<void> {
        // this check is in place so that this function will only be called for pseudo role creation events
        // when you create a new role, sometimes the result will be a new role named 'new role' that you later modify
        if (oldRole.name !== 'new role' || newRole.name === 'new role') return;

        // process this as if it was a new role
        await RoleCreateEventHandler.checkNewRoleRuleUpdate(this.eventName, newRole);
    }
}
