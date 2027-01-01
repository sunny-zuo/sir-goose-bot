import { ButtonInteraction, EmbedBuilder, inlineCode, MessageFlags, RESTJSONErrorCodes } from 'discord.js';
import { isObjectIdOrHexString } from 'mongoose';
import { Cooldown } from '#util/cooldown';
import type Client from '#src/Client';
import ButtonRoleModel from '#models/buttonRole.model';
import { logger } from '#util/logger';
import type { ButtonInteractionHandler } from './buttonInteractionHandler';

const unavailable = 'This role button is no longer available. Ask a server admin to check the post.';
const denied = 'I can’t update this role. Ask a server admin to check my role permissions.';

function problem(text: string) {
    return new EmbedBuilder().setColor('Red').setDescription(text);
}

async function toggle(interaction: ButtonInteraction<'cached'>, args: string) {
    let data: { _id?: unknown; roleId?: unknown } | null;
    try {
        data = JSON.parse(args);
    } catch {
        return problem(unavailable);
    }
    if (!data || typeof data._id !== 'string' || !isObjectIdOrHexString(data._id) || typeof data.roleId !== 'string')
        return problem(unavailable);

    const { guild, member, message } = interaction;
    const active = await ButtonRoleModel.exists({
        _id: data._id,
        guildId: guild.id,
        channelId: interaction.channelId,
        messageId: message.id,
        'roles.id': data.roleId,
    });
    if (!active) return problem(unavailable);

    const role = await guild.roles.fetch(data.roleId);
    if (!role || role.id === guild.id) return problem(unavailable);
    if (!role.editable) return problem(denied);

    const removing = member.roles.cache.has(role.id);
    if (removing) await member.roles.remove(role);
    else await member.roles.add(role);

    return new EmbedBuilder()
        .setColor(removing ? 'Yellow' : 'Green')
        .setDescription(`The role ${inlineCode(role.name)} was successfully ${removing ? 'removed' : 'added'}.`);
}

export class ButtonRole implements ButtonInteractionHandler {
    readonly customId = 'buttonRole';
    readonly cooldown = new Cooldown(600, 20);

    constructor(readonly client: Client) {}

    async execute(interaction: ButtonInteraction, args = ''): Promise<void> {
        if (!interaction.inCachedGuild()) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const embed = await toggle(interaction, args).catch((error) => {
            logger.warn({ messageId: interaction.message.id, code: error.code, error: error.name }, 'Could not toggle role');
            if (error.code === RESTJSONErrorCodes.UnknownRole) return problem(unavailable);
            if (error.code === RESTJSONErrorCodes.MissingPermissions || error.code === RESTJSONErrorCodes.MissingAccess)
                return problem(denied);
            return problem('I couldn’t confirm the change. Check your roles before trying again.');
        });
        await interaction.editReply({ embeds: [embed] });
    }
}
