import { configuredRoles } from '#src/verification/roles';
import Client from '#src/Client';
import { Role } from 'discord.js';
import { Modlog } from '#util/modlog';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import { refreshRolePosts } from '#src/interactions/buttonRoles/posts';

export class RoleDeleteEventHandler {
    readonly eventName = 'roleDelete';

    constructor(readonly client: Client) {}

    async execute(deletedRole: Role): Promise<void> {
        await this.checkVerificationRules(deletedRole);
        await refreshRolePosts(deletedRole, 'delete');
    }

    /**
     * Check if a deleted role is used for verification rules and notify the server moderators if so.
     */
    async checkVerificationRules(deletedRole: Role): Promise<void> {
        const guild = deletedRole.guild;
        const config = await GuildConfigCache.fetchConfig(guild.id);
        if (!config || !config.enableVerification) return;

        if (configuredRoles(config.verificationRules).some((role) => role.id === deletedRole.id)) {
            logger.info(
                {
                    event: { name: this.eventName },
                    role: { id: deletedRole.id, name: deletedRole.name },
                    guild: { id: guild.id },
                },
                'A role used for verification was deleted.'
            );

            await Modlog.logInfoMessage(
                guild,
                'Verification Role Deleted',
                `The role \`${deletedRole.name}\` was setup to be one of the roles assigned in the server's verification rules, but is now deleted. Please update the verification rules!`,
                'Red'
            );
        }
    }
}
