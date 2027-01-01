import { runCommand } from './runCommand';
import { MessageFlags, EmbedBuilder, Interaction, PermissionsBitField } from 'discord.js';
import Client from '#src/Client';
import { logger } from '#util/logger';

export class ChatInputCommandInteractionCreateEventHandler {
    readonly eventName = 'interactionCreate';
    readonly unknownErrorEmbed = new EmbedBuilder()
        .setDescription(
            'An unexpected error occured. Please try again or ask for help in the [support server](https://discord.gg/KHByMmrrw2).'
        )
        .setColor('Red');

    constructor(readonly client: Client) {}

    async execute(interaction: Interaction): Promise<void> {
        if (!interaction.isChatInputCommand()) return;

        const logInfo = { command: interaction.commandName, server: interaction.guild?.name };

        const client = this.client;
        const command = client.chatCommands.get(interaction.commandName);
        const args = interaction.options;

        if (!command || !command.enabled) {
            await interaction.reply({ embeds: [this.unknownErrorEmbed], flags: MessageFlags.Ephemeral });
            return logger.warn(logInfo, 'Received interaction for unknown or disabled command');
        }
        if (!command.isSlashCommand) {
            await interaction.reply({ embeds: [this.unknownErrorEmbed], flags: MessageFlags.Ephemeral });
            return logger.warn(logInfo, 'Received interaction for non-slash command');
        }
        if (interaction.guild && interaction.guild.available === false) {
            await interaction.reply({ embeds: [this.unknownErrorEmbed], flags: MessageFlags.Ephemeral });
            return logger.warn(logInfo, 'Received interaction for command in unavailable guild');
        }
        if (command.isRateLimited(interaction.user.id)) {
            await interaction.reply({
                embeds: [
                    new EmbedBuilder()
                        .setDescription(
                            `Slow down! You're using commands a bit too quickly; this command can only be used ${command.cooldownMaxUses} time(s) every ${command.cooldownSeconds} seconds.`
                        )
                        .setColor('Yellow'),
                ],
                flags: MessageFlags.Ephemeral,
            });
            return;
        }
        if (command.guildOnly && !interaction.guild) {
            logger.warn(logInfo, 'Received interaction for command that is server only in DMs');
            await interaction.reply({
                embeds: [new EmbedBuilder().setDescription('This command can only be used inside Discord servers.').setColor('Red')],
            });
            return;
        }
        // TODO: refactor how responses work here, `checkCommandPermissions` should not be sending messages itself
        // and should probably just return a boolean or an error message that can be sent later
        if (!(await command.checkCommandPermissions(interaction))) {
            if (
                interaction.channel &&
                !interaction.channel.isDMBased() &&
                interaction.channel.guild.members.me &&
                !interaction.channel
                    .permissionsFor(interaction.channel.guild.members.me)
                    .has([PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.EmbedLinks])
            ) {
                logger.debug(logInfo, 'Bot lacks permissions to send permission error message in channel');
                await interaction.user
                    .send({
                        content:
                            'I tried to respond to your command, but I do not have permission to view the channel, send messages and/or embed links in the channel the command was triggered in.',
                    })
                    .catch((err) => logger.warn({ ...logInfo, err }, 'Could not explain missing permissions by DM'));
            }

            return;
        }

        await runCommand('slash', command.name, interaction.guild?.name, () => command.execute(interaction, args));
    }
}
