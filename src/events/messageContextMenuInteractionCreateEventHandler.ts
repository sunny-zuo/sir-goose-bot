import { MessageFlags, EmbedBuilder, Interaction, PermissionsBitField } from 'discord.js';
import Client from '#src/Client';
import { runCommand } from './runCommand';

export class MessageContextMenuCommandInteractionCreateEventHandler {
    readonly eventName = 'interactionCreate';

    constructor(readonly client: Client) {}

    async execute(interaction: Interaction): Promise<void> {
        if (!interaction.isMessageContextMenuCommand()) return;

        const client = this.client;
        const command = client.messageContextMenuCommands.get(interaction.commandName);

        if (!command || !command.enabled) return;
        if (!command.isMessageContextMenuCommand) return;
        if (interaction.guild && interaction.guild.available === false) return;
        if (command.isRateLimited(interaction.user.id)) {
            await interaction.reply({
                content: `Slow down! You're using commands a bit too quickly; this command can only be used ${command.cooldownMaxUses} time(s) every ${command.cooldownSeconds} seconds.`,
                flags: MessageFlags.Ephemeral,
            });
            return;
        }
        if (command.guildOnly && !interaction.guild) {
            await interaction.reply({
                embeds: [
                    new EmbedBuilder().setColor('Red').setDescription('This command can only be used inside Discord servers and not DMs.'),
                ],
                flags: MessageFlags.Ephemeral,
            });

            return;
        }
        if (!(await command.checkCommandPermissions(interaction))) {
            if (
                interaction.channel &&
                !interaction.channel.isDMBased() &&
                interaction.channel.guild.members.me &&
                !interaction.channel
                    .permissionsFor(interaction.channel.guild.members.me)
                    .has([PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.EmbedLinks])
            ) {
                await interaction.user
                    .send({
                        content:
                            'I tried to respond to your command, but I do not have permission to view the channel, send messages and/or embed links in the channel the command was triggered in.',
                    })
                    .catch(() => null);
            }

            return;
        }

        await runCommand('menu', command.name, interaction.guild?.name, () => command.execute(interaction));
    }
}
