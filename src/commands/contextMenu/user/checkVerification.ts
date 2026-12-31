import type { UserContextMenuCommandInteraction } from 'discord.js';
import type Client from '#src/Client';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { checkVerification } from '#commands/chat/verification/verifycheck';
import { UserContextMenuCommand } from './UserContextMenuCommand';

export class CheckVerification extends UserContextMenuCommand {
    constructor(client: Client) {
        super(client, {
            name: 'Check Verification',
            category: 'Verification',
            guildOnly: true,
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
        });
    }

    execute(interaction: UserContextMenuCommandInteraction): Promise<void> {
        return checkVerification(interaction, interaction.targetUser);
    }
}
