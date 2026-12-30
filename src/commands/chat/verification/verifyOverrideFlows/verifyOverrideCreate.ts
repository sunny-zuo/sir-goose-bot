import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import {
    MessageFlags,
    ChatInputCommandInteraction,
    DiscordjsErrorCodes,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    StringSelectMenuOptionBuilder,
    StringSelectMenuBuilder,
    ButtonStyle,
    inlineCode,
    User,
    ButtonInteraction,
    Guild,
    UserSelectMenuBuilder,
    UserContextMenuCommandInteraction,
} from 'discord.js';
import type { Profile } from '#src/verification/identity';
import { VerificationDefaultStartingYears, VerificationDepartmentList } from '#types/Verification';
import { assignGuildRoles, previewGuildRoles, RolePreview } from '#services/roleAssignmentService';
import { describeProblem, overrideRoleChanges } from '#util/roleMessages';
import { logger } from '#util/logger';
import { OverrideScope } from '#models/verificationOverride.model';
import { createOverrides } from '#services/verificationOverrides';
import { isDeepStrictEqual } from 'util';
import { Modlog } from '#util/modlog';
import { catchUnknownMessage } from '#util/message';

export async function handleCreateOverride(
    interaction: ChatInputCommandInteraction | UserContextMenuCommandInteraction,
    targetUsers: User[],
    selectedDept?: string,
    selectedYear?: string
) {
    if (selectedDept && selectedDept.length > 100) {
        await interaction.editReply('Department names must be 100 characters or fewer.');
        return;
    }

    const embed = new EmbedBuilder()
        .setColor('Blue')
        .setTitle('Create verification override')
        .setDescription(
            'Choose which profile fields to replace in this server. An overridden department replaces all imported departments. A year change keeps them.\n\n' +
                'A member without a linked profile needs both a department and an entrance year to qualify. Overrides stay active after rejoining until an admin deletes them.\n\n' +
                `Use ${inlineCode('/verifyoverride create')} to supply a value outside the lists.`
        );
    const selection = () => ({
        attachments: [],
        embeds: [embed],
        components: renderSelectionComponents(targetUsers, selectedDept, selectedYear),
    });
    const message = await interaction.editReply(selection());
    // A fresh timeout on every click could outlive the original reply token.
    const expiresAt = Date.now() + 10 * 60 * 1000;
    const waitForChoice = () =>
        message.awaitMessageComponent({ time: Math.max(1, expiresAt - Date.now()), filter: (i) => i.user.id === interaction.user.id });
    const cancelled = { content: 'Override cancelled. No changes were made.', embeds: [], components: [], attachments: [] };

    try {
        for (;;) {
            const choice = await waitForChoice();
            if (!choice.inCachedGuild()) return;
            if (choice.isUserSelectMenu()) {
                targetUsers = [...choice.users.values()];
                await choice.update(selection());
                continue;
            }
            if (choice.isStringSelectMenu()) {
                if (choice.customId === 'verifyoverrideDepartmentSelect') selectedDept = choice.values[0];
                if (choice.customId === 'verifyoverrideYearSelect') selectedYear = choice.values[0];
                await choice.update(selection());
                continue;
            }
            if (!choice.isButton()) continue;
            if (choice.customId === 'verifyoverrideCancel') {
                await choice.update(cancelled);
                return;
            }
            if (choice.customId !== 'verifyoverrideContinue' || (!selectedDept && !selectedYear)) continue;

            await choice.deferUpdate();
            const values = { department: selectedDept, entranceYear: selectedYear ? Number(selectedYear) : undefined };
            const plans = await proposedPlans(choice.guild, targetUsers, values);
            const { issues, changes } = describeOverrides(targetUsers, plans);
            if (issues.length) {
                await choice.followUp({
                    embeds: [new EmbedBuilder().setColor('Red').setDescription(issues.join('\n'))],
                    flags: MessageFlags.Ephemeral,
                });
                continue;
            }
            await choice.editReply(confirmation(choice.guild, values, changes));
            const answer = await waitForChoice();
            if (!answer.isButton() || !answer.inCachedGuild()) return;
            if (answer.customId === 'verifyoverrideConfirmBack') {
                await answer.update(selection());
                continue;
            }
            if (answer.customId !== 'verifyoverrideConfirmCreate') {
                await answer.update(cancelled);
                return;
            }
            await saveOverrides(answer, targetUsers, values, plans);
            return;
        }
    } catch (error) {
        if (error.code !== DiscordjsErrorCodes.InteractionCollectorError) throw error;
        await interaction
            .editReply({ content: 'Override creation expired. No changes were made.', embeds: [], components: [], attachments: [] })
            .catch(catchUnknownMessage);
    }
}

function proposedPlans(guild: Guild, users: User[], values: Partial<Profile>) {
    return Promise.all(users.map((user) => previewGuildRoles(guild, user.id, { kind: 'create', values })));
}

function describeOverrides(users: User[], previews: RolePreview[]) {
    const issues: string[] = [];
    const changes: { user: User; preview: RolePreview }[] = [];
    for (const [index, preview] of previews.entries()) {
        const user = users[index];
        if (!preview.success) {
            issues.push(`${user} — ${describeProblem(preview, users.length === 1 ? 5 : 1)}`);
        } else if (preview.value.selection.kind === 'unverified') {
            issues.push(`${user} — Select both a department and an entrance year for this user.`);
        } else {
            changes.push({ user, preview });
        }
    }
    return { issues, changes };
}

function overrideDetails(values: Partial<Profile>) {
    return `Department: ${inlineCode(values.department ?? '<unchanged>')}\nEntrance year: ${inlineCode(
        values.entranceYear?.toString() ?? '<unchanged>'
    )}`;
}

function confirmation(guild: Guild, values: Partial<Profile>, changes: { user: User; preview: RolePreview }[]) {
    const details = overrideDetails(values);
    const { text, files } = overrideRoleChanges(guild, changes, 4096 - details.length - 2);
    const embed = new EmbedBuilder().setColor('Orange').setTitle('Confirm override creation').setDescription(`${details}\n\n${text}`);
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('verifyoverrideConfirmCreate').setLabel('Create').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('verifyoverrideConfirmBack').setLabel('Back').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('verifyoverrideConfirmCancel').setLabel('Cancel').setStyle(ButtonStyle.Danger)
    );
    return { embeds: [embed], components: [buttons], files };
}

async function saveOverrides(interaction: ButtonInteraction<'cached'>, users: User[], values: Partial<Profile>, approved: RolePreview[]) {
    await interaction.deferUpdate();
    const { guild } = interaction;
    const cancel = (content: string) => interaction.editReply({ content, embeds: [], components: [], attachments: [] });
    if (!interaction.memberPermissions.has(VERIFICATION_ADMIN_PERMISSIONS)) {
        await cancel('You no longer have permission to create overrides.');
        return;
    }
    if (!isDeepStrictEqual(approved, await proposedPlans(guild, users, values))) {
        await cancel('The members or expected roles changed. No overrides were created. Review the new preview and try again.');
        return;
    }
    const created = await createOverrides(
        { guildId: guild.id, scope: OverrideScope.GUILD },
        users.map((user) => user.id),
        interaction.user.id,
        values
    );
    if (!created) {
        await cancel('An override already exists or is being created for one of these users. Review the users and try again.');
        return;
    }

    const issues: string[] = [];
    for (const user of users) {
        const result = await assignGuildRoles(guild, user.id, { kind: 'override' });
        if (!result.success) issues.push(`${user} — ${describeProblem(result, users.length === 1 ? 5 : 1)}`);
        else if (result.value.selection.kind === 'unverified')
            issues.push(`${user} — This override no longer supplies a complete profile. Review the department and entrance year.`);
        await Modlog.logUserAction(
            guild,
            interaction.user,
            `Verification override created for ${user} by ${interaction.user}.\n${overrideDetails(values)}`
        ).catch((error) => logger.warn(error, 'Failed to log override creation'));
    }
    const status = issues.length ? `Some roles could not be synced:\n${issues.join('\n')}` : 'Roles are up to date.';
    const embed = new EmbedBuilder()
        .setColor(issues.length ? 'Orange' : 'Green')
        .setDescription(`Created verification overrides for ${users.join(', ')}.\n${overrideDetails(values)}\n\n${status}`);
    await interaction.editReply({ embeds: [embed], components: [], attachments: [] });
}

function createUsersSelectMenu(targetUsers: User[]): ActionRowBuilder<UserSelectMenuBuilder> {
    return new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
        new UserSelectMenuBuilder()
            .setCustomId('verifyoverrideUsersSelect')
            .setPlaceholder('Select user(s) to create override for.')
            .setMinValues(1)
            .setMaxValues(10)
            .setDefaultUsers(targetUsers.map((user) => user.id))
    );
}

function createDepartmentSelectMenu(selected?: string): ActionRowBuilder<StringSelectMenuBuilder> {
    const departmentOptionList = VerificationDepartmentList.map((dept) => {
        return new StringSelectMenuOptionBuilder()
            .setLabel(dept.name)
            .setValue(dept.name)
            .setDescription(dept.description)
            .setEmoji(dept.emoji)
            .setDefault(selected === dept.name);
    });
    if (selected !== undefined && VerificationDepartmentList.every((dept) => dept.name !== selected)) {
        departmentOptionList.splice(
            0,
            0,
            new StringSelectMenuOptionBuilder()
                .setLabel(selected)
                .setValue(selected)
                .setDescription('Department name manually entered for the command')
                .setDefault(true)
        );
    }
    return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('verifyoverrideDepartmentSelect')
            .addOptions(departmentOptionList)
            .setPlaceholder('No department selected.')
            .setMinValues(0)
            .setMaxValues(1)
    );
}

function createYearSelectMenu(selected?: string): ActionRowBuilder<StringSelectMenuBuilder> {
    const yearArray = [...VerificationDefaultStartingYears].map((year) => year.toString());
    if (selected !== undefined && !yearArray.includes(selected)) yearArray.push(selected);
    yearArray.sort((a, b) => Number(a) - Number(b));

    const yearOptions = yearArray.map((year) => {
        return new StringSelectMenuOptionBuilder()
            .setLabel(year)
            .setValue(year)
            .setDescription(`Entered UWaterloo in ${year}`)
            .setDefault(year === selected);
    });

    return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('verifyoverrideYearSelect')
            .addOptions(yearOptions)
            .setPlaceholder('No entrance year selected.')
            .setMinValues(0)
            .setMaxValues(1)
    );
}

function createConfirmCancelButtons(selectedDept?: string, selectedYear?: string): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(`verifyoverrideContinue`)
            .setLabel('Continue')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(selectedDept === undefined && selectedYear === undefined),
        new ButtonBuilder().setCustomId(`verifyoverrideCancel`).setLabel('Cancel').setStyle(ButtonStyle.Danger)
    );
}

function renderSelectionComponents(targetUsers: User[], selectedDept?: string, selectedYear?: string) {
    return [
        createUsersSelectMenu(targetUsers),
        createDepartmentSelectMenu(selectedDept),
        createYearSelectMenu(selectedYear),
        createConfirmCancelButtons(selectedDept, selectedYear),
    ];
}
