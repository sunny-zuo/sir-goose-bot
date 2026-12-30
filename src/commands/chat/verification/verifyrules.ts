import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { ChatInputCommandInteraction, ActionRowBuilder, ButtonBuilder, PermissionsBitField, ButtonStyle } from 'discord.js';
import { ChatCommand } from '../ChatCommand';
import Client from '#src/Client';
import { GuildConfigCache } from '#util/guildConfigCache';
import { verificationRulesMessage } from '#util/roleMessages';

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

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply();

        const config = await GuildConfigCache.fetchConfig(interaction.guild!.id);

        const button = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`verifyRules`).setLabel('Update Rules').setStyle(ButtonStyle.Primary)
        );
        await interaction.editReply({ ...verificationRulesMessage(config), components: [button] });
    }
}
