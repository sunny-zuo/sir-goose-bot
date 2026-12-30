import { ChatCommand } from '../ChatCommand';
import Client from '#src/Client';
import { Message, ChatInputCommandInteraction, EmbedBuilder, inlineCode } from 'discord.js';

export class Ping extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'ping',
            description: "Get Sir Goose's heartbeat and round trip API latency.",
            category: 'Info',
            cooldownSeconds: 5,
        });
    }

    async execute(interaction: Message | ChatInputCommandInteraction): Promise<void> {
        const payload = { embeds: [new EmbedBuilder().setDescription('Pinging...').setColor('Blue')] };
        const message = this.isMessage(interaction)
            ? await interaction.reply(payload)
            : ((await interaction.reply({ ...payload, withResponse: true })).resource?.message ?? (await interaction.fetchReply()));
        const ping = message.createdTimestamp - interaction.createdTimestamp;
        const embed = new EmbedBuilder()
            .setDescription(
                `Pong! Sir Goose's roundtrip latency is ${inlineCode(`${ping}ms`)}. The websocket heartbeat is ${inlineCode(`${this.client.ws.ping}ms`)}.`
            )
            .setColor('Blue');

        await message.edit({ embeds: [embed] });
    }
}
