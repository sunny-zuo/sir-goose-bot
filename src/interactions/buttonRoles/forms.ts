import {
    ComponentType,
    LabelBuilder,
    ModalBuilder,
    ModalSubmitFields,
    RoleSelectMenuBuilder,
    roleMention,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import { roleButtonLabel } from '#util/messageComponents';
import { addRoles, addTargets, Layout, MAX_ROWS, ROW_SIZE } from './layout';

export const CREATE_ROLES_MODAL = 'createRoleButtons';
export const DEFAULT_MESSAGE = "Select role(s) to add/remove. The button will add the role if you don't have it, and remove it if you do.";

function rolePicker(max: number) {
    return new LabelBuilder()
        .setLabel('Roles')
        .setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('roles').setMinValues(1).setMaxValues(max));
}

function textInput(value = '') {
    const field = new TextInputBuilder().setCustomId('message').setStyle(TextInputStyle.Paragraph).setMaxLength(4000);
    const label = new LabelBuilder().setLabel('Message');
    if (value.length > 4000) {
        // Older slash commands could fill all 4,096 characters of an embed.
        label.setDescription('This message is too long to show here. Enter a replacement or close to keep it.');
    } else {
        field.setRequired(false).setPlaceholder('Leave blank for the standard instructions.');
        if (value) field.setValue(value);
    }
    return label.setTextInputComponent(field);
}

export function createForm() {
    return new ModalBuilder()
        .setCustomId(CREATE_ROLES_MODAL)
        .setTitle('Create role buttons')
        .addLabelComponents(
            rolePicker(MAX_ROWS * ROW_SIZE).setDescription(
                'Members can give themselves these roles. You’ll arrange the buttons in a private preview.'
            ),
            textInput()
        );
}

export function editTextForm(customId: string, message: string) {
    return new ModalBuilder().setCustomId(customId).setTitle('Edit message').addLabelComponents(textInput(message));
}

export function addRolesForm(customId: string, rows: Layout, name: (id: string) => string) {
    const targets = addTargets(rows);
    const form = new ModalBuilder().setCustomId(customId);
    if (targets.length === 1) {
        const { index, space } = targets[0];
        return form.setTitle(`Add ${space === 1 ? 'a role' : 'roles'} to row ${index + 1}`).addLabelComponents(rolePicker(space));
    }
    const menu = new StringSelectMenuBuilder().setCustomId('row').setMinValues(1).setMaxValues(1);
    for (const { index, space } of targets) {
        const last = rows[index]?.at(-1);
        menu.addOptions({
            label: last ? `Row ${index + 1} · After ${roleButtonLabel(name(last))}` : `New row (row ${index + 1})`,
            description: space === 1 ? '1 space left' : `${space} spaces left`,
            value: String(index),
            default: index === targets[0].index,
        });
    }
    return form
        .setTitle('Add roles')
        .addLabelComponents(
            new LabelBuilder().setLabel('Add to').setStringSelectMenuComponent(menu),
            rolePicker(Math.max(...targets.map((t) => t.space)))
        );
}

export function submittedRows(fields: ModalSubmitFields, rows: Layout) {
    const targets = addTargets(rows);
    const row = targets.length === 1 ? targets[0].index : Number(fields.getStringSelectValues('row')[0]);
    return addRoles(rows, row, selectedRoles(fields), roleMention);
}

// Resolved roles are keyed by ID. Only the field values retain the order Discord submitted.
export function selectedRoles(fields: ModalSubmitFields): readonly string[] {
    const field = fields.getField('roles');
    return field.type === ComponentType.RoleSelect ? field.values : [];
}

export function submittedMessage(fields: ModalSubmitFields): string {
    const text = fields.getTextInputValue('message');
    return text.trim() ? text : DEFAULT_MESSAGE;
}
