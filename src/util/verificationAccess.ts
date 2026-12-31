import type { RepliableInteraction } from 'discord.js';
import { VERIFICATION_ADMIN_PERMISSIONS } from './constants';

// memberPermissions includes channel grants. Verification affects the entire server.
export function canManageVerification(interaction: RepliableInteraction): interaction is RepliableInteraction<'cached'> {
    return interaction.inCachedGuild() && !!interaction.member?.permissions.has(VERIFICATION_ADMIN_PERMISSIONS);
}
