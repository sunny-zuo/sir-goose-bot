import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    DiscordjsErrorCodes,
    EmbedBuilder,
    Role,
    inlineCode,
} from 'discord.js';
import GuildConfigModel from '#models/guildConfig.model';
import type Client from '#src/Client';
import { configuredRoles } from '#src/verification/roles';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import { Modlog } from '#util/modlog';
import { EventHandler } from './eventHandler';

export class RoleCreateEventHandler implements EventHandler {
    readonly eventName = 'roleCreate';

    constructor(readonly client: Client) {}

    async execute(newRole: Role): Promise<void> {
        await RoleCreateEventHandler.checkNewRoleRuleUpdate(this.eventName, newRole);
    }

    static async checkNewRoleRuleUpdate(eventName: string, { guild, id, name }: Role): Promise<void> {
        const config = await GuildConfigCache.fetchConfig(guild.id);
        if (!config.enableVerification) return;

        const sources = configuredRoles(config.verificationRules).filter((role) => role.name === name);
        const sourceId = sources[0]?.id;
        if (!sourceId || sourceId === id || sources.some((role) => role.id !== sourceId)) return;

        const embed = new EmbedBuilder()
            .setTitle('Replace verification role?')
            .setColor('Blue')
            .setDescription(
                `The new role <@&${id}> (${id}) matches ${inlineCode(name)} (${sourceId}) in the verification rules. ` +
                    'Replacing it lets Sir Goose add and remove the new role, including manual grants. Members keep the old role.'
            )
            .setTimestamp();
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId('replaceVerificationRole').setLabel('Replace role').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('ignoreVerificationRole').setLabel('Ignore').setStyle(ButtonStyle.Secondary)
        );
        const message = await Modlog.logMessage(guild, { embeds: [embed], components: [row] });
        if (!message) return;

        const choice = await message
            .awaitMessageComponent({
                filter: (i) => i.inCachedGuild() && i.memberPermissions.has(VERIFICATION_ADMIN_PERMISSIONS),
                time: 30 * 60 * 1000,
                componentType: ComponentType.Button,
            })
            .catch((error) => {
                if (error.code !== DiscordjsErrorCodes.InteractionCollectorError) throw error;
            });

        const finish = (description: string, color: 'Green' | 'Grey' = 'Grey') => ({
            embeds: [embed.setTitle('Verification role replacement').setDescription(description).setColor(color).setTimestamp()],
            components: [],
        });
        if (!choice) {
            await message.edit(finish(`The prompt for ${inlineCode(name)} expired. No rules were changed.`));
            return;
        }
        await choice.deferUpdate();
        if (choice.customId !== 'replaceVerificationRole') {
            await choice.editReply(finish(`${choice.user} kept the current rules for ${inlineCode(name)}.`));
            return;
        }

        // Discord mutates cached roles in place. Check both ends of the proposed
        // replacement against the IDs and name that were shown to the moderator.
        const [current, target] = await Promise.all([
            GuildConfigModel.findOne({ guildId: guild.id }),
            guild.roles.fetch(id, { force: true }),
        ]);
        const matches = configuredRoles(current?.verificationRules).filter((role) => role.name === name);
        if (
            !current?.enableVerification ||
            !target?.editable ||
            target.name !== name ||
            !matches.length ||
            matches.some((role) => role.id !== sourceId)
        ) {
            await choice.editReply(finish('The rules, role or bot permissions changed. Review /verifyrules. No rules were changed.'));
            return;
        }
        for (const role of matches) role.id = id;
        await current.save();
        logger.info(
            { event: { name: eventName }, guildId: guild.id, sourceId, id, moderatorId: choice.user.id },
            'Replaced verification role'
        );
        await choice.editReply(
            finish(`${choice.user} replaced ${inlineCode(name)} (${sourceId}) with <@&${id}> in the verification rules.`, 'Green')
        );
    }
}
