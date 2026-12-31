import { MessageFlags, type Guild, type RepliableInteraction } from 'discord.js';
import { AdminConfigCache, FLAGS } from '#util/adminConfigCache';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import { verificationSetupHint } from '#util/roleMessages';

export async function overridesAvailable(guildId: string): Promise<boolean> {
    const preview = await AdminConfigCache.getConfig(FLAGS.VERIFY_OVERRIDE_PREVIEW, 'false');
    if (preview === 'false') return true;
    const allowed = await AdminConfigCache.getConfig(FLAGS.VERIFY_OVERRIDE_GUILDS, '');
    return allowed.split(',').some((id) => id.trim() === guildId);
}

export async function overrideAccessError(interaction: RepliableInteraction): Promise<string | undefined> {
    // memberPermissions includes channel overrides. This action changes roles across the server.
    if (!interaction.inCachedGuild() || !interaction.member?.permissions.has(VERIFICATION_ADMIN_PERMISSIONS)) {
        return 'You need both Manage Server and Manage Roles for the whole server to manage verification overrides.';
    }
    try {
        const config = await GuildConfigCache.fetchConfig(interaction.guild.id);
        if (!config.enableVerification) return `Verification is not enabled in this server.\n\n${verificationSetupHint}`;
        if (!(await overridesAvailable(interaction.guild.id))) {
            return 'Verification overrides are in private preview. Ask in the [support server](https://discord.gg/KHByMmrrw2) for access.';
        }
    } catch (error) {
        logger.error(error, 'Could not check verification override access');
        return 'I couldn’t check the verification settings. Please try again later.';
    }
}

export async function beginOverride(interaction: RepliableInteraction): Promise<Guild | undefined> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const error = await overrideAccessError(interaction);
    if (error) {
        await interaction.editReply(error);
        return;
    }
    return interaction.guild ?? undefined;
}
