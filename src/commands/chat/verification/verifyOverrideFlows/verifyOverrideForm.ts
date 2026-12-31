import {
    ButtonInteraction,
    ChatInputCommandInteraction,
    ComponentType,
    LabelBuilder,
    MessageFlags,
    ModalBuilder,
    ModalSubmitFields,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    TextDisplayBuilder,
    User,
    UserContextMenuCommandInteraction,
    UserSelectMenuBuilder,
} from 'discord.js';
import type { Profile } from '#src/verification/identity';
import type { Result } from '#types/index';
import { VerificationDefaultStartingYears, VerificationDepartmentList } from '#types/Verification';
import { overrideAccessError } from './verifyOverrideAccess';

export const overrideFormId = 'verifyOverrideCreate';
export const minEntranceYear = 2000;
export const maxEntranceYear = new Date().getFullYear() + 3;
const maxMembers = 10;

export type OverrideDraft = { users: User[]; values: Partial<Profile> };

function invalidOverrideFields({ department, entranceYear }: Partial<Profile>): string | undefined {
    if (department && department.length > 100) return 'Department names must be 100 characters or fewer.';
    if (
        entranceYear !== undefined &&
        (!Number.isInteger(entranceYear) || entranceYear < minEntranceYear || entranceYear > maxEntranceYear)
    ) {
        return `Please enter a whole entrance year from ${minEntranceYear} to ${maxEntranceYear}.`;
    }
}

export async function openOverrideForm(
    interaction: ChatInputCommandInteraction | UserContextMenuCommandInteraction | ButtonInteraction,
    draft: OverrideDraft
) {
    // A modal must be the initial response. The preview gets its own private reply on submit.
    const error = (await overrideAccessError(interaction)) ?? invalidOverrideFields(draft.values);
    if (error) {
        await interaction.reply({ content: error, flags: MessageFlags.Ephemeral });
        return;
    }
    await interaction.showModal(overrideForm(draft));
}

export function overrideForm({ users, values: { department, entranceYear } }: OverrideDraft) {
    const members = new UserSelectMenuBuilder().setCustomId('members').setMinValues(1).setMaxValues(maxMembers);
    if (users.length) members.setDefaultUsers(users.map((user) => user.id));

    const departments = VerificationDepartmentList.map(({ name, description, emoji }) =>
        new StringSelectMenuOptionBuilder()
            .setLabel(name)
            .setValue(name)
            .setDescription(description)
            .setEmoji(emoji)
            .setDefault(name === department)
    );
    if (department && !VerificationDepartmentList.some(({ name }) => name === department)) {
        departments.unshift(new StringSelectMenuOptionBuilder().setLabel(department).setValue(department).setDefault(true));
    }
    // Discord allows 25 options. Keep one place for a year supplied with the command.
    const years = VerificationDefaultStartingYears.slice(-24);
    if (entranceYear !== undefined && !years.includes(entranceYear)) years.push(entranceYear);
    const yearOptions = years
        .sort((a, b) => a - b)
        .map((year) => ({
            label: String(year),
            value: String(year),
            default: year === entranceYear,
        }));

    return new ModalBuilder()
        .setTitle('Create a server override')
        .setCustomId(overrideFormId)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                'Choose at least one field. Leave a field blank to keep its current value. You’ll review role changes before saving.'
            )
        )
        .addLabelComponents(
            new LabelBuilder().setLabel('Members').setUserSelectMenuComponent(members),
            new LabelBuilder()
                .setLabel('Department')
                .setDescription('Replaces all departments, including imports. For custom values, use /verifyoverride create.')
                .setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId('department')
                        .setRequired(false)
                        .setMinValues(0)
                        .setPlaceholder('Keep current departments')
                        .addOptions(departments)
                ),
            new LabelBuilder()
                .setLabel('Entrance year')
                .setDescription('Use the year they started at Waterloo. Members need both fields to qualify without a linked account.')
                .setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId('year')
                        .setRequired(false)
                        .setMinValues(0)
                        .setPlaceholder('Keep current entrance year')
                        .addOptions(yearOptions)
                )
        );
}

export function readOverrideForm(fields: ModalSubmitFields): Result<OverrideDraft, string> {
    const selection = fields.getField('members');
    // Never silently save only the members Discord could resolve.
    if (
        selection.type !== ComponentType.UserSelect ||
        !selection.users?.size ||
        selection.users.size !== selection.values.length ||
        selection.users.size > maxMembers
    ) {
        return { success: false, error: 'I couldn’t find all the selected members. Open the form and try again.' };
    }
    const users = [...selection.users.values()];
    const department = fields.getStringSelectValues('department')?.[0]?.trim() || undefined;
    const year = fields.getStringSelectValues('year')?.[0];
    const values = { department, entranceYear: year ? Number(year) : undefined };
    const error = invalidOverrideFields(values);
    return error ? { success: false, error } : { success: true, value: { users, values } };
}
