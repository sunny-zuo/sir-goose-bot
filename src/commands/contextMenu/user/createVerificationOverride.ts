import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { UserContextMenuCommandInteraction, PermissionsBitField } from 'discord.js';
import Client from '#src/Client';
import { UserContextMenuCommand } from './UserContextMenuCommand';
import { beginOverride } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideAccess';
import { handleCreateOverride } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideCreate';

export class CreateVerificationOverride extends UserContextMenuCommand {
    constructor(client: Client) {
        super(client, {
            name: 'Create Verification Override',
            category: 'Verification',
            guildOnly: true,
            clientPermissions: [PermissionsBitField.Flags.ManageRoles],
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
        });
    }

    async execute(interaction: UserContextMenuCommandInteraction): Promise<void> {
        if (await beginOverride(interaction)) await handleCreateOverride(interaction, [interaction.targetUser]);
    }
}
