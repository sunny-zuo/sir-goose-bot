import { ChatInputCommandInteraction, PermissionsBitField } from 'discord.js';
import Client from '#src/Client';
import { offerBulkSync } from '#src/interactions/bulkSync/flow';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { ChatCommand } from '../ChatCommand';

export class VerifyAll extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verifyall',
            description: 'Review and sync roles for verified and unverified members',
            category: 'Admin',
            cooldownSeconds: 3600,
            cooldownMaxUses: 5,
            isTextCommand: false,
            isSlashCommand: true,
            guildOnly: true,
            clientPermissions: [PermissionsBitField.Flags.ManageRoles],
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
        });
    }

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        if (!interaction.guild) return;
        await interaction.deferReply();

        await offerBulkSync(interaction);
    }
}
