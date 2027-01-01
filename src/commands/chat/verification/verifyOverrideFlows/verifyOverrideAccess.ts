import { MessageFlags, type Guild, type RepliableInteraction } from 'discord.js';
import { canManageVerification } from '#util/verificationAccess';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import { verificationSetupHint } from '#util/roleMessages';

export async function overrideAccessError(interaction: RepliableInteraction): Promise<string | undefined> {
    if (!canManageVerification(interaction)) {
        return 'You need both Manage Server and Manage Roles for the whole server to manage verification overrides.';
    }
    try {
        const config = await GuildConfigCache.fetchConfig(interaction.guild.id);
        if (!config.enableVerification) return `Verification is not enabled in this server.\n\n${verificationSetupHint}`;
    } catch (error) {
        logger.error({ err: error }, 'Could not check verification override access');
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
