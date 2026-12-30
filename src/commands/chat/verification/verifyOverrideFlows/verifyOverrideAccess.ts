import { MessageFlags, ChatInputCommandInteraction, EmbedBuilder, Guild, UserContextMenuCommandInteraction } from 'discord.js';
import { AdminConfigCache, FLAGS } from '#util/adminConfigCache';
import { GuildConfigCache } from '#util/guildConfigCache';
import { verificationSetupHint } from '#util/roleMessages';

export async function beginOverride(
    interaction: ChatInputCommandInteraction | UserContextMenuCommandInteraction
): Promise<Guild | undefined> {
    if (!interaction.inCachedGuild()) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild } = interaction;
    const config = await GuildConfigCache.fetchConfig(guild.id);
    if (!config.enableVerification) {
        await interaction.editReply({
            embeds: [
                new EmbedBuilder()
                    .setColor('Red')
                    .setDescription(`Verification is not enabled in this server.\n\n${verificationSetupHint}`),
            ],
        });
        return;
    }

    if ((await AdminConfigCache.getConfig(FLAGS.VERIFY_OVERRIDE_PREVIEW, 'false')) === 'true') {
        const allowed = await AdminConfigCache.getConfig(FLAGS.VERIFY_OVERRIDE_GUILDS, '');
        if (!allowed.split(',').some((id) => id.trim() === guild.id)) {
            await interaction.editReply({
                embeds: [
                    new EmbedBuilder()
                        .setColor('Yellow')
                        .setDescription(
                            'This feature is in private preview. Want early access? Ask in the [support server](https://discord.gg/KHByMmrrw2).'
                        ),
                ],
            });
            return;
        }
    }
    return guild;
}
