import {
    ActionRowBuilder,
    ApplicationCommandOptionType,
    ButtonBuilder,
    ButtonStyle,
    ChatInputCommandInteraction,
    CommandInteractionOptionResolver,
    EmbedBuilder,
    MessageFlags,
    User,
    UserContextMenuCommandInteraction,
    userMention,
} from 'discord.js';
import type Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import { assignGuildRoles, previewAdminSync } from '#services/roleAssignmentService';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { canManageVerification } from '#util/verificationAccess';
import { catchUnknownMessage, waitForButton } from '#util/message';
import { logger } from '#util/logger';
import { openOverrideForm } from './verifyOverrideFlows/verifyOverrideForm';
import { memberReport, serverReport, checkProblem } from './verificationDiagnostics';

export class VerifyCheck extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'verifycheck',
            description: 'Check verification setup or review one member’s roles privately',
            category: 'Admin',
            guildOnly: true,
            isTextCommand: false,
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
            options: [
                {
                    name: 'member',
                    description: 'Choose a member or leave blank to check this server',
                    type: ApplicationCommandOptionType.User,
                    required: false,
                },
            ],
        });
    }

    execute(interaction: ChatInputCommandInteraction, args: Omit<CommandInteractionOptionResolver, 'getMessage' | 'getFocused'>) {
        return checkVerification(interaction, args.getUser('member'));
    }
}

const permissionError = 'You need Manage Server and Manage Roles for the whole server to check verification.';

export async function checkVerification(interaction: ChatInputCommandInteraction | UserContextMenuCommandInteraction, target: User | null) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!canManageVerification(interaction)) {
        await interaction.editReply(permissionError);
        return;
    }

    try {
        if (!target) {
            await interaction.editReply({ embeds: [await serverReport(interaction.guild)] });
            return;
        }
        await checkMember(interaction, target);
    } catch (error) {
        logger.error({ guildId: interaction.guild.id, error: error?.name }, 'Could not finish verification check');
        await interaction
            .editReply({
                content: 'I couldn’t finish the check. Run `/verifycheck` again to see the latest roles.',
                embeds: [],
                components: [],
                attachments: [],
            })
            .catch(catchUnknownMessage);
    }
}

async function checkMember(interaction: ChatInputCommandInteraction<'cached'> | UserContextMenuCommandInteraction<'cached'>, target: User) {
    const { guild } = interaction;
    const preview = await previewAdminSync(guild, target.id);
    if (!preview.success) {
        await interaction.editReply({ embeds: [checkProblem(target.id, preview)] });
        return;
    }

    const plan = preview.value;
    const canSync = plan.add.length > 0 || plan.remove.length > 0;
    const row = new ActionRowBuilder<ButtonBuilder>();
    if (canSync) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId('verifycheckSync')
                .setLabel('Sync roles')
                .setStyle(plan.remove.length ? ButtonStyle.Danger : ButtonStyle.Primary)
        );
    }
    if (!preview.hasGuildOverride) {
        row.addComponents(
            new ButtonBuilder().setCustomId('verifycheckOverride').setLabel('Create override').setStyle(ButtonStyle.Secondary)
        );
    }
    if (canSync) row.addComponents(new ButtonBuilder().setCustomId('verifycheckCancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary));

    const message = await interaction.editReply({
        ...memberReport(guild, target.id, preview),
        components: row.components.length ? [row] : [],
    });
    if (!row.components.length) return;
    const choice = await waitForButton(message, interaction.user.id);
    if (!choice) {
        await interaction.editReply({ components: [] }).catch(catchUnknownMessage);
        return;
    }
    if (!canManageVerification(choice) || choice.guild.id !== guild.id) {
        await choice.update({ content: permissionError, embeds: [], components: [], attachments: [] });
        return;
    }
    if (choice.customId === 'verifycheckOverride' && !preview.hasGuildOverride) {
        await openOverrideForm(choice, { users: [target], values: {} });
        await interaction.editReply({ components: [] }).catch(catchUnknownMessage);
        return;
    }
    if (choice.customId !== 'verifycheckSync' || !canSync) {
        await choice.update({ components: [] });
        return;
    }

    await choice.update({ content: 'Syncing roles…', components: [] });
    const result = await assignGuildRoles(guild, target.id, { kind: 'admin-sync', approved: plan, requestedBy: choice.user.id });
    const embed = result.success
        ? new EmbedBuilder()
              .setTitle('Roles synced')
              .setColor('Green')
              .setDescription(`Verification roles are up to date for ${userMention(target.id)}.`)
        : checkProblem(target.id, result);
    await choice.editReply({ content: null, embeds: [embed], components: [], attachments: [] });
}
