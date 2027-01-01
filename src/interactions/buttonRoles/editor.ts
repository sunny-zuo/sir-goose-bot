import { isDeepStrictEqual } from 'node:util';
import {
    ButtonInteraction,
    InteractionCollector,
    Message,
    MessageFlags,
    RepliableInteraction,
    ModalMessageModalSubmitInteraction,
    StringSelectMenuInteraction,
} from 'discord.js';
import { logger } from '#util/logger';
import { catchUnknownMessage } from '#util/message';
import { addRolesForm, editTextForm, submittedRows, submittedMessage } from './forms';
import { changeRole, Draft, validLayout } from './layout';
import { BUTTON_ROLE_PERMISSIONS, loadPost, resolveRoles, savePost } from './posts';
import { closed, preview } from './views';

type Choice = ButtonInteraction<'cached'> | StringSelectMenuInteraction<'cached'> | ModalMessageModalSubmitInteraction<'cached'>;

const denied = 'You need Manage Server and Manage Roles for the whole server to edit role buttons.';

export async function openEditor(interaction: RepliableInteraction, input: Draft | string): Promise<void> {
    if (!interaction.inCachedGuild() || !interaction.member.permissions.has(BUTTON_ROLE_PERMISSIONS)) {
        await interaction.reply({ content: denied, flags: MessageFlags.Ephemeral });
        return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        if (typeof input === 'string') {
            const post = await loadPost(interaction.member, input);
            if (typeof post === 'string') {
                await interaction.editReply(post);
                return;
            }
            await edit(interaction, post.draft, post.message);
        } else if (input.rows.length && validLayout(input.rows)) {
            await edit(interaction, input);
        } else {
            await interaction.editReply('Run `/buttonrole create` and choose between 1 and 25 different roles.');
        }
    } catch (error) {
        logger.error({ error: error.name, code: error.code, guildId: interaction.guildId }, 'Could not edit role buttons');
        await interaction
            .editReply({
                ...closed('I couldn’t finish editing. Check the post and my channel permissions before trying again.'),
                flags: MessageFlags.IsComponentsV2,
            })
            .catch(catchUnknownMessage);
    }
}

async function edit(interaction: RepliableInteraction<'cached'>, initial: Draft, source?: Message) {
    const { guild, user } = interaction;
    const name = (id: string) => guild.roles.cache.get(id)?.name ?? 'Deleted role';
    const target = source && { messageId: source.id, original: initial };
    const history = [initial];
    let selected: string | undefined;
    let version = 0;

    function render(notice?: string) {
        const [draft] = history;
        const roles = resolveRoles(interaction.member, draft.rows, guild.roles.cache);
        if (!notice && typeof roles === 'string') notice = roles;
        const editing = source && { url: source.url, changed: !isDeepStrictEqual(draft, initial) };
        return preview({ draft, selected, version, editing, canUndo: history.length > 1, notice }, name);
    }

    // Selection is temporary. Only changes to the post belong in the undo history.
    function apply(choice: Choice, action: string, id: string): string | undefined {
        const [draft] = history;
        let next = draft;
        if (action === 'undo' && history.length > 1) history.shift();
        else if (action === 'role' && draft.rows.flat().includes(id)) selected = selected === id ? undefined : id;
        else if (action === 'done') selected = undefined;
        else if (choice.isModalSubmit()) {
            if (action === 'text') next = { ...draft, message: submittedMessage(choice.fields) };
            if (action === 'add') {
                const rows = submittedRows(choice.fields, draft.rows);
                if (typeof rows === 'string') return rows;
                next = { ...draft, rows };
            }
        } else if (selected && choice.isStringSelectMenu()) {
            next = { ...draft, rows: changeRole(draft.rows, selected, Number(choice.values[0])) };
        } else if (selected && (action === 'left' || action === 'right' || action === 'split' || action === 'remove')) {
            next = { ...draft, rows: changeRole(draft.rows, selected, action) };
            if (action === 'remove') selected = undefined;
        }
        if (!isDeepStrictEqual(draft, next)) history.unshift(next);
    }

    const message = await interaction.editReply(render());
    // A single message-scoped collector also receives forms opened by its buttons.
    // Closing a form leaves the editor ready for the next click.
    const collector = new InteractionCollector<Choice>(interaction.client, {
        message,
        time: 10 * 60 * 1000,
        filter: (i) =>
            i.user.id === user.id &&
            i.guildId === guild.id &&
            i.inCachedGuild() &&
            (i.isButton() || i.isStringSelectMenu() || (i.isModalSubmit() && i.isFromMessage())) &&
            i.customId.startsWith('roleDraft:'),
    });

    try {
        for await (const [choice] of collector) {
            if (!choice.member.permissions.has(BUTTON_ROLE_PERMISSIONS)) {
                await choice.update(closed(denied));
                return;
            }
            const [draft] = history;
            const [, revision, action, id] = choice.customId.split(':');
            if (Number(revision) !== version) {
                await choice.reply({ content: 'The preview changed. Try again from the latest preview.', flags: MessageFlags.Ephemeral });
                continue;
            }
            if (choice.isButton() && (action === 'add' || action === 'text')) {
                await choice.showModal(
                    action === 'add' ? addRolesForm(choice.customId, draft.rows, name) : editTextForm(choice.customId, draft.message)
                );
                continue;
            }
            if (action === 'cancel') {
                await choice.update(closed('Draft discarded. Nothing changed.'));
                return;
            }

            version++;
            if (action === 'publish') {
                await choice.deferUpdate();
                const result = await savePost(choice.member, choice.channelId, draft, target);
                if ('url' in result) {
                    await choice.editReply(closed(`[Role buttons ${target ? 'updated' : 'posted'}](${result.url}).`));
                    return;
                }
                if (!result.retry) {
                    await choice.editReply(closed(result.error));
                    return;
                }
                await choice.editReply(render(result.error));
                continue;
            }
            const notice = apply(choice, action, id);
            await choice.update(render(notice));
        }
        await interaction.editReply(closed('This draft expired. Nothing changed.')).catch(catchUnknownMessage);
    } finally {
        collector.stop();
    }
}
