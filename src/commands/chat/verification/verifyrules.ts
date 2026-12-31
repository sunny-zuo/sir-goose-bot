import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { ChatInputCommandInteraction, PermissionsBitField } from 'discord.js';
import { ChatCommand } from '../ChatCommand';
import Client from '#src/Client';
import { showVerificationRules } from '#src/interactions/ruleImport/panel';

export class VerifyRules extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verifyrules',
            description: 'Set or see verification rules. Create a ruleset here: https://sebot.sunnyzuo.com/',
            category: 'Admin',
            guildOnly: true,
            isTextCommand: false,
            clientPermissions: [PermissionsBitField.Flags.ManageRoles],
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
        });
    }

    execute(interaction: ChatInputCommandInteraction): Promise<void> {
        return showVerificationRules(interaction);
    }
}
