import { configuredRoles } from '#src/verification/roles';
import { EventHandler } from './eventHandler';
import Client from '#src/Client';
import { Role } from 'discord.js';
import { Modlog } from '#util/modlog';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import ButtonRoleModel from '#models/buttonRole.model';
import { updateRoleButton, roleButtonId, roleButtonRows } from '#util/messageComponents';

export class RoleDeleteEventHandler implements EventHandler {
    readonly eventName = 'roleDelete';
    readonly client: Client;

    constructor(client: Client) {
        this.client = client;
    }

    async execute(deletedRole: Role): Promise<void> {
        await this.checkVerificationRules(deletedRole);
        await this.updateButtonRolePrompts(deletedRole);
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

    async updateButtonRolePrompts(deletedRole: Role): Promise<void> {
        const guild = deletedRole.guild;

        const prompts = await ButtonRoleModel.find({ guildId: guild.id, 'roles.id': deletedRole.id });
        if (!prompts || !prompts.length) return;

        for (const prompt of prompts) {
            prompt.roles = prompt.roles.filter((r) => r.id !== deletedRole.id);
            await prompt.save();

            const promptChannel = await guild.channels.fetch(prompt.channelId).catch(() => null);
            if (!promptChannel || !promptChannel.isTextBased()) continue;

            const promptMessage = await promptChannel.messages.fetch(prompt.messageId);
            if (!promptMessage) continue;

            const rows = roleButtonRows(promptMessage.components);
            if (rows && updateRoleButton(rows, roleButtonId(deletedRole.id, prompt.id), null)) {
                await promptMessage.edit({ components: rows });
            }
        }
    }
}
