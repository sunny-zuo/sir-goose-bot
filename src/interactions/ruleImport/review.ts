import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    DiscordjsErrorCodes,
    EmbedBuilder,
    MessageFlags,
    ModalSubmitInteraction,
} from 'discord.js';
import { offerBulkSync } from '#commands/chat/verification/verifyall';
import { reviewRules, RuleDraft, saveRules } from '#services/ruleImport';
import { logger } from '#util/logger';
import { catchUnknownMessage } from '#util/message';
import { roleMentions } from '#util/roleMessages';
import { canManageVerification } from '#util/verificationAccess';
import { readRuleInput } from './input';
import { rulePreview } from './preview';

const denied = 'You need Manage Server and Manage Roles for the whole server. No rules changed.';
const clear = { components: [], embeds: [], attachments: [] };

function problem(detail: string) {
    return {
        embeds: [new EmbedBuilder().setTitle('No rules changed').setDescription(detail).setColor('Orange')],
        components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setCustomId('verifyRules').setLabel('Update Rules').setStyle(ButtonStyle.Primary)
            ),
        ],
        attachments: [],
        allowedMentions: { parse: [] },
    };
}

export async function reviewRuleImport(interaction: ModalSubmitInteraction | ButtonInteraction) {
    if (!canManageVerification(interaction)) {
        await interaction.reply({ flags: MessageFlags.Ephemeral, content: denied });
        return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild } = interaction;
    let saved = false;
    try {
        const input = 'fields' in interaction ? await readRuleInput(interaction.fields) : null;
        if (input && !input.success) {
            await interaction.editReply(problem(input.error));
            return;
        }
        const result = await reviewRules(guild, input ? { text: input.value } : { restore: true });
        if (!result.success) {
            await interaction.editReply(problem(result.error));
            return;
        }

        const draft = result.value;
        const choice = await confirmDraft(interaction, draft, !input);
        if (!choice) return;
        const config = await saveRules(guild, draft);
        if (!config) {
            await choice.editReply(
                problem('Roles or settings changed during review. Check the current rules with `/verifyrules` and try again.')
            );
            return;
        }
        saved = true;
        if (config.enableVerification) await offerBulkSync(choice, draft.released);
        else await choice.editReply(disabledReceipt(draft));
    } catch (error) {
        logger.error({ guildId: guild.id, error: error?.name }, 'Could not finish rule import');
        const content = saved
            ? 'Rules saved. Check roles with `/verifycheck` before retrying a sync.'
            : 'I couldn’t finish the import. Check `/verifyrules` before trying again.';
        await interaction.editReply({ ...clear, content }).catch(catchUnknownMessage);
    }
}

async function confirmDraft(
    interaction: ModalSubmitInteraction<'cached'> | ButtonInteraction<'cached'>,
    draft: RuleDraft,
    restoring: boolean
) {
    const { guild, user } = interaction;
    const preview = rulePreview(draft, restoring);
    if (!preview) {
        const next = draft.current.enableVerification ? 'Use `/verifyall` to sync existing members.' : 'Enable verification in `/config`.';
        await interaction.editReply(`These rules are already saved. ${next}`);
        return;
    }
    const message = await interaction.editReply({
        embeds: [await preview.embed(guild, user.id)],
        components: preview.components,
        files: preview.files,
        allowedMentions: { parse: [] },
    });

    const expires = Date.now() + 10 * 60 * 1000;
    while (Date.now() < expires) {
        const choice = await message
            .awaitMessageComponent({
                time: expires - Date.now(),
                filter: (i) => i.user.id === user.id,
            })
            .catch((error) => {
                if (error.code !== DiscordjsErrorCodes.InteractionCollectorError) throw error;
                return null;
            });
        if (!choice) break;
        if (!canManageVerification(choice) || choice.guild.id !== guild.id) {
            await choice.update({ ...clear, content: denied });
            return;
        }
        if (choice.isButton() && choice.customId === 'saveRules') {
            await choice.deferUpdate();
            return choice;
        }
        if (!choice.isUserSelectMenu() || choice.customId !== 'ruleExample') {
            await choice.update({ ...clear, content: 'Cancelled. No rules changed.' });
            return;
        }
        await choice.deferUpdate();
        await choice.editReply({ embeds: [await preview.embed(guild, user.id, choice.values[0])], allowedMentions: { parse: [] } });
    }
    await interaction.editReply({ ...clear, content: 'This preview expired. No rules changed. Open `/verifyrules` to try again.' });
}

function disabledReceipt({ released }: RuleDraft) {
    let description = 'Rules saved. To turn on verification, open `/config` → **Verification** → **Enable**.';
    if (released.length) {
        const names = roleMentions(released.map((role) => role.id));
        const pronoun = released.length === 1 ? 'it' : 'them';
        description += `\n\nSir Goose will no longer add or remove ${names} during verification. Members who have ${pronoun} keep ${pronoun}.`;
    }
    return { ...clear, embeds: [new EmbedBuilder().setColor('Blue').setDescription(description)] };
}
