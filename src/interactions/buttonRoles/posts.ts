import { isDeepStrictEqual } from 'node:util';
import {
    ChannelType,
    EmbedBuilder,
    Guild,
    GuildMember,
    GuildTextBasedChannel,
    Message,
    PermissionFlagsBits,
    RESTJSONErrorCodes,
    Role,
    roleMention,
} from 'discord.js';
import type { HydratedDocument } from 'mongoose';
import ButtonRoleModel, { ButtonRole } from '#models/buttonRole.model';
import { logger } from '#util/logger';
import { publicRoleButtons, roleButtonRows } from '#util/messageComponents';
import { changeRole, Draft, Layout, validLayout } from './layout';

const LIMIT = 50;
export const BUTTON_ROLE_PERMISSIONS = [PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageGuild];

type Prompt = HydratedDocument<ButtonRole>;
interface Post {
    prompt: Prompt;
    message: Message;
    draft: Draft;
}

export interface EditTarget {
    messageId: string;
    original: Draft;
}

async function canPost(channel: GuildTextBasedChannel, member: GuildMember, editing = false) {
    const { ViewChannel, SendMessages, SendMessagesInThreads, ReadMessageHistory, ManageThreads } = PermissionFlagsBits;
    const permissions = channel.permissionsFor(member);
    if (!permissions?.has([ViewChannel, channel.isThread() ? SendMessagesInThreads : SendMessages])) return false;
    if (editing && !permissions.has(ReadMessageHistory)) return false;
    // Thread permissions come from the parent channel, even for non-members.
    if (channel.type !== ChannelType.PrivateThread || permissions.has(ManageThreads)) return true;
    return !!(await channel.members.fetch({ member: member.id, force: true }).catch(() => null));
}

async function fetchPost(guild: Guild, prompt: Prompt, member?: GuildMember): Promise<Post | string> {
    try {
        const channel = await guild.channels.fetch(prompt.channelId);
        if (!channel?.isTextBased()) return 'I can’t access the channel for this post.';
        if (member && !(await canPost(channel, member, true))) {
            return 'You need to be able to read and send messages in the channel with this post.';
        }
        const message = await channel.messages.fetch({ message: prompt.messageId, force: true });
        const text = message.embeds[0]?.description;
        const rows = roleButtonRows(message.components, prompt.id, prompt.roles);
        if (message.author.id !== guild.client.user.id || !text || message.embeds.length !== 1 || !rows || !validLayout(rows)) {
            return 'I can’t safely edit this message. Choose a role post made by Sir Goose.';
        }
        return { prompt, message, draft: { message: text, rows } };
    } catch (error) {
        if (error.code !== RESTJSONErrorCodes.UnknownMessage && error.code !== RESTJSONErrorCodes.UnknownChannel) throw error;
        await prompt.deleteOne();
        return 'That post or its channel was deleted.';
    }
}

export async function loadPost(member: GuildMember, messageId: string) {
    const prompt = await ButtonRoleModel.findOne({ guildId: member.guild.id, messageId });
    if (!prompt) return 'I couldn’t find that role post. Open the menu on a Sir Goose post and choose **Edit role buttons**.';
    return fetchPost(member.guild, prompt, member);
}

type SaveResult = { url: string } | { error: string; retry?: boolean };

// Only store the real message ID. If persistence fails, undo the Discord write.
async function persist(prompt: Prompt, message: Message, previous?: Message): Promise<SaveResult> {
    try {
        await prompt.save();
        return message;
    } catch (error) {
        logger.error({ error: error.name, code: error.code, messageId: message.id }, 'Could not save role buttons');
        try {
            if (previous) await message.edit({ embeds: previous.embeds, components: previous.components });
            else await message.delete();
        } catch (rollbackError) {
            logger.error({ error: rollbackError.name, code: rollbackError.code, messageId: message.id }, 'Could not undo role button post');
            return { error: `I couldn’t finish saving or undo the change. Please check [the post](${message.url}) before trying again.` };
        }
        return { error: 'I couldn’t save the buttons, so I undid the change. Please try again.', retry: true };
    }
}

async function replacePost({ message, prompt, draft: original }: Post, draft: Draft, roles: ButtonRole['roles']): Promise<SaveResult> {
    const previous = new Map(prompt.roles.map((r) => [r.id, r.name]));
    const changedRoles = previous.size !== roles.length || roles.some((r) => previous.get(r.id) !== r.name);
    const edited = await message.edit({
        components: publicRoleButtons(draft.rows, prompt.id, roles),
        embeds: draft.message === original.message ? undefined : [EmbedBuilder.from(message.embeds[0]).setDescription(draft.message)],
        allowedMentions: { parse: [] },
    });
    // Reordering or editing the text only affects Discord. The database has no rows.
    if (!changedRoles) return edited;
    prompt.roles = roles;
    return persist(prompt, edited, message);
}

// Use the same checks in the preview and on save, with freshly fetched roles at save time.
export function resolveRoles(member: GuildMember, rows: Layout, available: ReadonlyMap<string, Role>): ButtonRole['roles'] | string {
    const roles: ButtonRole['roles'] = [];
    for (const id of rows.flat()) {
        const role = available.get(id);
        if (!role) return 'A role was deleted. Remove its button to continue.';
        if (id === member.guild.id || role.managed) return `${roleMention(id)} can’t be self-assigned. Remove it to continue.`;
        if (!role.editable) return `I can’t assign ${roleMention(id)}. Move my role above it or remove its button.`;
        if (member.id !== member.guild.ownerId && member.roles.highest.comparePositionTo(role) <= 0) {
            return `You can only offer roles below your highest role. Remove ${roleMention(id)} to continue.`;
        }
        roles.push({ id, name: role.name });
    }
    return roles;
}

export async function savePost(member: GuildMember, channelId: string, draft: Draft, target?: EditTarget): Promise<SaveResult> {
    const guild = member.guild;
    if (!draft.rows.length || !validLayout(draft.rows))
        return { error: 'Choose at least one role, with up to five buttons per row.', retry: true };
    const current = await guild.roles.fetch();
    if (!member.permissions.has(BUTTON_ROLE_PERMISSIONS))
        return { error: 'You need Manage Server and Manage Roles to save these buttons.' };
    const roles = resolveRoles(member, draft.rows, current);
    if (typeof roles === 'string') return { error: roles, retry: true };

    if (target) {
        const post = await loadPost(member, target.messageId);
        if (typeof post === 'string') return { error: post };
        if (!isDeepStrictEqual(post.draft, target.original)) {
            return { error: 'Someone changed this post. Open **Edit role buttons** on the message to start from the latest version.' };
        }
        if (isDeepStrictEqual(post.draft, draft)) return post.message;
        return replacePost(post, draft, roles);
    }

    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isSendable() || !(await canPost(channel, member))) return { error: 'Choose a channel where you can send messages.' };
    if ((await ButtonRoleModel.countDocuments({ guildId: guild.id })) >= LIMIT) {
        return { error: `This server already has ${LIMIT} role posts. Delete an old post before creating another.`, retry: true };
    }
    const prompt = new ButtonRoleModel({ guildId: guild.id, channelId, roles });
    const message = await channel.send({
        embeds: [new EmbedBuilder().setDescription(draft.message).setColor('#2F3136')],
        components: publicRoleButtons(draft.rows, prompt.id, roles),
        allowedMentions: { parse: [] },
    });
    prompt.messageId = message.id;
    return persist(prompt, message);
}

export async function refreshRolePosts(role: Role, action: 'rename' | 'delete') {
    const prompts = await ButtonRoleModel.find({ guildId: role.guild.id, 'roles.id': role.id });
    for (const prompt of prompts) {
        try {
            const post = await fetchPost(role.guild, prompt);
            if (typeof post === 'string') {
                logger.warn({ messageId: prompt.messageId }, post);
                continue;
            }
            const roles =
                action === 'delete'
                    ? prompt.roles.filter((r) => r.id !== role.id)
                    : prompt.roles.map((r) => (r.id === role.id ? { id: role.id, name: role.name } : r));
            const rows = action === 'delete' ? changeRole(post.draft.rows, role.id, 'remove') : post.draft.rows;
            await replacePost(post, { ...post.draft, rows }, roles);
        } catch (error) {
            logger.warn({ error: error.name, code: error.code, messageId: prompt.messageId }, 'Could not update role buttons');
        }
    }
}
