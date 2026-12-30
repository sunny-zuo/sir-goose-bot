import { ChatCommand } from '../ChatCommand';
import Client from '#src/Client';
import { ChatInputCommandInteraction, EmbedBuilder, inlineCode } from 'discord.js';
import { GuildConfigCache } from '#util/guildConfigCache';
import UserModel from '#models/user.model';
import { prepareRules } from '#src/verification/roles';
import { describeProblem } from '#util/roleMessages';

export class VerifyStats extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verifystats',
            description: "Shows stats relating to verification in the guild you're in.",
            category: 'Verification',
            guildOnly: true,
            isTextCommand: false,
            cooldownSeconds: 60,
        });
    }

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const { guild } = interaction;
        if (!guild) return;

        await interaction.deferReply();

        const config = await GuildConfigCache.fetchConfig(guild.id);

        if (!config.enableVerification) {
            const embed = new EmbedBuilder()
                .setTitle('Verification Not Enabled')
                .setDescription("Verification is not enabled on this server, so I can't display any stats.")
                .setColor('Yellow')
                .setTimestamp();
            await interaction.editReply({ embeds: [embed] });
            return;
        }

        const rules = prepareRules(config.verificationRules);
        if (!rules.success) {
            await interaction.editReply({ content: describeProblem(rules) });
            return;
        }

        const [allMembers, allRoles] = await Promise.all([guild.members.fetch(), guild.roles.fetch()]);
        const roles = allRoles.filter((role) => rules.value.managed.has(role.id)).sort((a, b) => b.rawPosition - a.rawPosition);

        const maxInfoLabelLength = 16;
        const maxRoleNameLength = Math.max(
            maxInfoLabelLength,
            roles.reduce((max, role) => Math.max(max, role.name.length), 0)
        );

        const userMembers = allMembers.filter((member) => !member.user.bot);
        const botMembers = allMembers.filter((member) => member.user.bot);

        const userIds = userMembers.map((member) => member.id);
        const verifiedUserCount = await UserModel.countDocuments({ verified: true, discordId: { $in: userIds } });

        const percentage = userMembers.size ? ((100 * verifiedUserCount) / userMembers.size).toFixed(2) : '0.00';
        const roleLines = roles.map((role) => `${this.formatLabel(role.name, maxRoleNameLength)} ${role.members.size} Members`);
        const embed = new EmbedBuilder()
            .setTitle('Server Verification Stats')
            .setColor('Blue')
            .setDescription(
                `
                ${this.formatLabel('Total Members', maxInfoLabelLength)} ${allMembers.size} (${userMembers.size} users, ${
                    botMembers.size
                } bots)
                ${this.formatLabel('Linked accounts', maxInfoLabelLength)} ${verifiedUserCount}/${userMembers.size} (${percentage}%)
                `
            )
            .addFields({
                name: 'Roles',
                value: roleLines.join('\n').slice(0, 1024) || 'No configured roles could be found.',
            })
            .setTimestamp();

        const guildIconURL = guild.iconURL();
        guildIconURL ? embed.setThumbnail(guildIconURL) : null;

        await interaction.editReply({ embeds: [embed] });
    }

    formatLabel(label: string, length: number): string {
        return inlineCode(`${label.padStart(length)}:`);
    }
}
