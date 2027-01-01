import Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import { GuildConfigCache } from '#util/guildConfigCache';
import { AdminConfigCache } from '#util/adminConfigCache';
import { logger } from '#util/logger';
import { ChatInputCommandInteraction } from 'discord.js';

export class Reload extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'reload',
            description: 'Reloads all configs from database and updates cache',
            category: 'Owner',
            ownerOnly: true,
            isSlashCommand: true,
            isTextCommand: false,
            displayHelp: false,
        });
    }

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply();

        try {
            await Promise.all([GuildConfigCache.reloadCache(), AdminConfigCache.reloadCache()]);
        } catch (error) {
            logger.error({ err: error }, 'Could not reload all settings');
            await interaction.editReply('I couldn’t reload all settings. Check the logs and try again.');
            return;
        }

        await interaction.editReply({ content: 'All guild and admin settings have been successfully reloaded!' });
    }
}
