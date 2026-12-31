import { GuildMember, EmbedBuilder, RESTJSONErrorCodes, inlineCode } from 'discord.js';
import Client from '#src/Client';
import { assignGuildRoles } from '#services/roleAssignmentService';
import { logger } from '#util/logger';

export class GuildMemberAddEventHandler {
    readonly eventName = 'guildMemberAdd';

    constructor(readonly client: Client) {}

    async execute(member: GuildMember): Promise<void> {
        logger.info({ event: { name: this.eventName }, guild: { id: member.guild.id }, member: { id: member.id } });

        const result = await assignGuildRoles(member.guild, member.id);
        if (!result.success || result.value.selection.kind === 'unverified') return;

        const { desired, selection } = result.value;
        const embed = new EmbedBuilder().setTitle(`Welcome to ${member.guild.name}!`).setColor('Green');
        if (selection.kind === 'no-match') {
            embed
                .setColor('Blue')
                .setDescription(
                    'No verification rule in this server matches your profile. Contact a server admin if you expected to receive a role.'
                );
        } else if (desired.length) {
            // Guild role mentions do not resolve in a direct message.
            const names = desired.slice(0, 15).map((id) => inlineCode(member.guild.roles.cache.get(id)?.name ?? id));
            const extra = desired.length > names.length ? ` and ${desired.length - names.length} more` : '';
            embed.setDescription(`Your verification roles are up to date: ${names.join(', ')}${extra}.`);
        } else {
            embed.setDescription('You’re verified in this server!');
        }

        await member.send({ embeds: [embed] }).catch((error) => {
            const context = { event: { name: this.eventName }, guild: { id: member.guild.id }, member: { id: member.id } };
            if (error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser) {
                logger.info(context, 'Skipping welcome message because DMs are closed');
            } else {
                logger.error({ ...context, error });
            }
        });
    }
}
