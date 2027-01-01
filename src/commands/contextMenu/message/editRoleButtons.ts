import { MessageContextMenuCommandInteraction, PermissionFlagsBits } from 'discord.js';
import type Client from '#src/Client';
import { openEditor } from '#src/interactions/buttonRoles/editor';
import { BUTTON_ROLE_PERMISSIONS } from '#src/interactions/buttonRoles/posts';
import { MessageContextMenuCommand } from './MessageContextMenuCommand';

export class EditRoleButtons extends MessageContextMenuCommand {
    constructor(client: Client) {
        super(client, {
            name: 'Edit role buttons',
            category: 'Message',
            guildOnly: true,
            userPermissions: BUTTON_ROLE_PERMISSIONS,
            clientPermissions: [PermissionFlagsBits.ManageRoles],
            cooldownSeconds: 600,
            cooldownMaxUses: 12,
        });
    }

    execute(interaction: MessageContextMenuCommandInteraction) {
        return openEditor(interaction, interaction.targetId);
    }
}
