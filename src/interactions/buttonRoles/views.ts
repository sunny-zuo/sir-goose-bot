import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    roleMention,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
} from 'discord.js';
import { roleButtonLabel } from '#util/messageComponents';
import { addTargets, destinations, Draft, Layout, locate, MAX_ROWS } from './layout';

interface Preview {
    draft: Draft;
    version: number;
    editing?: { url: string; changed: boolean };
    canUndo: boolean;
    selected?: string;
    notice?: string;
}

function moveMenu(customId: string, rows: Layout, selected: string, label: (id: string) => string) {
    const choices = destinations(rows, selected);
    if (!choices.length) return;
    const menu = new StringSelectMenuBuilder().setCustomId(customId);
    if (choices.every((c) => c.swap)) menu.setPlaceholder('Swap with a role in another row…');
    else if (choices.some((c) => c.swap)) menu.setPlaceholder('Move or swap with another row…');
    else menu.setPlaceholder('Move to another row…');

    choices.forEach(({ row, position, swap }, index) => {
        const value = String(index);
        if (row === rows.length) {
            const alone = rows.some((buttons) => buttons.length === 1 && buttons[0] === selected);
            menu.addOptions({ value, label: alone ? 'Move row to the bottom' : `New row · Only ${label(selected)}` });
            return;
        }
        const buttons = rows[row];
        const anchor = buttons[position] ?? buttons.at(-1)!;
        const relation = swap ? 'Swap with' : buttons[position] ? 'Before' : 'After';
        const duplicate = buttons.some((id) => id !== anchor && label(id) === label(anchor));
        menu.addOptions({
            value,
            label: `Row ${row + 1} · ${relation} ${label(anchor)}`,
            description: duplicate ? `Position ${buttons.indexOf(anchor) + 1}` : undefined,
        });
    });
    return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function preview(view: Preview, name: (id: string) => string) {
    const {
        draft: { rows, message },
        version,
        editing,
        canUndo,
        selected,
        notice,
    } = view;
    const label = (id: string) => roleButtonLabel(name(id));
    const button = (action: string, text: string, disabled = false, style = ButtonStyle.Secondary) =>
        new ButtonBuilder().setCustomId(`roleDraft:${version}:${action}`).setLabel(text).setStyle(style).setDisabled(disabled);
    const text = message.length > 3700 ? message.slice(0, 3650).toWellFormed() + '… (Preview shortened.)' : message;
    const components: (TextDisplayBuilder | ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>)[] = [
        new TextDisplayBuilder().setContent(text),
        ...rows.map((row) =>
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                row.map((id) => button(`role:${id}`, label(id), false, id === selected ? ButtonStyle.Success : ButtonStyle.Primary))
            )
        ),
    ];

    // Five full rows, two text displays, a select and the controls use all 40 V2 components.
    const actions = new ActionRowBuilder<ButtonBuilder>();
    const hint = new TextDisplayBuilder();
    components.push(hint);
    let instruction: string;
    if (selected) {
        const { row, position } = locate(rows, selected);
        instruction = `${roleMention(selected)} · Row ${row + 1}, position ${position + 1}`;
        const menu = moveMenu(`roleDraft:${version}:move`, rows, selected, label);
        if (menu) components.push(menu);
        actions.addComponents(
            button('left', '←', position === 0),
            button('right', '→', position === rows[row].length - 1),
            button('split', 'Start row here', position === 0 || rows.length === MAX_ROWS),
            button('remove', 'Remove', false, ButtonStyle.Danger),
            button('done', 'Done', false, ButtonStyle.Primary)
        );
    } else {
        instruction = rows.length ? 'Choose a button to move or remove it.' : 'Add at least one role to post.';
        if (editing) instruction += ` [View original post](${editing.url})`;
        actions.addComponents(
            button('publish', editing ? 'Save changes' : 'Post', !rows.length || editing?.changed === false, ButtonStyle.Success),
            button('add', 'Add roles', !addTargets(rows).length),
            button('text', 'Edit text'),
            button('undo', 'Undo', !canUndo),
            button('cancel', 'Cancel')
        );
    }
    hint.setContent(notice ? `${notice}\n${instruction}` : instruction);
    components.push(actions);
    return { components, flags: MessageFlags.IsComponentsV2 as const, allowedMentions: { parse: [] } };
}

export function closed(text: string) {
    return { components: [new TextDisplayBuilder().setContent(text)], allowedMentions: { parse: [] } };
}
