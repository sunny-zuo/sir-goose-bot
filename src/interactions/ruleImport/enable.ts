import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, ModalSubmitInteraction } from 'discord.js';
import { offerBulkSync } from '#commands/chat/verification/verifyall';
import { enableSavedRules } from '#services/ruleImport';
import type { RoleData } from '#types/Verification';
import { logger } from '#util/logger';
import { catchUnknownMessage, waitForButton } from '#util/message';
import { roleMentions } from '#util/roleMessages';
import { canManageVerification } from '#util/verificationAccess';

export async function offerEnable(
    interaction: ButtonInteraction | ModalSubmitInteraction,
    revision: Date | undefined,
    released?: readonly RoleData[]
) {
    const title = released ? 'Rules saved' : 'Rules already saved';
    let note = '';
    if (released?.length) {
        const names = roleMentions(released.map((role) => role.id));
        const pronoun = released.length === 1 ? 'it' : 'them';
        note = `\n\nSir Goose will no longer add or remove ${names} during verification. Members who have ${pronoun} keep ${pronoun}.`;
    }
    const receipt = (text: string) => ({
        embeds: [new EmbedBuilder().setTitle(title).setColor('Blue').setDescription(text)],
        attachments: [],
        components: [],
        allowedMentions: { parse: [] },
    });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('enableVerification').setStyle(ButtonStyle.Success).setLabel('Enable verification')
    );
    const message = await interaction.editReply({
        ...receipt('Verification is off. You can sync existing members after enabling it.' + note),
        components: [row],
    });
    const choice = await waitForButton(message, interaction.user.id);
    if (!choice) {
        await interaction
            .editReply(receipt('You can enable verification in `/config` → **Verification**.' + note))
            .catch(catchUnknownMessage);
        return;
    }
    if (choice.customId !== 'enableVerification' || !canManageVerification(choice) || choice.guild.id !== interaction.guild?.id) {
        await choice.update(receipt('You need Manage Server and Manage Roles to enable verification.'));
        return;
    }
    await choice.deferUpdate();
    let enabled = false;
    try {
        const result = await enableSavedRules(choice.guild, revision);
        if (!result.success) {
            await choice.editReply(receipt(result.error));
            return;
        }
        enabled = true;
        await offerBulkSync(choice, { title: 'Verification enabled' });
    } catch (error) {
        logger.error({ guildId: choice.guild.id, error: error?.name }, 'Could not finish verification setup');
        const detail = enabled
            ? 'Verification is on. Check roles with `/verifycheck` before retrying a sync.'
            : 'I couldn’t confirm whether verification is on. Check `/config` → **Verification**.';
        await choice.editReply(receipt(detail)).catch(catchUnknownMessage);
    }
}
