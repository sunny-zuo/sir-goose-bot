import { MessageFlags, ChatInputCommandInteraction, EmbedBuilder, GuildMember, PermissionsBitField } from 'discord.js';
import Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import { GuildConfigCache } from '#util/guildConfigCache';
import { verificationSetupHint } from '#util/roleMessages';
import { sendVerificationReplies } from '#util/verification';

export class Verify extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verify',
            description: 'Verify your UW identity to receive roles',
            category: 'Verification',
            isTextCommand: false,
            cooldownSeconds: 600,
            cooldownMaxUses: 5,
        });
    }

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const config = await GuildConfigCache.fetchConfig(interaction.guild?.id);

        if (interaction.guild && config.enableVerification === false) {
            const member = interaction.member as GuildMember | null;

            let infoString = 'This server does not have verification enabled.';
            if (member && member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                infoString += `\n${verificationSetupHint}`;
            }

            const embed = new EmbedBuilder().setDescription(infoString).setColor('Yellow');
            await interaction.editReply({ embeds: [embed] });
            return;
        }

        await sendVerificationReplies(this.client, interaction);
    }
}
