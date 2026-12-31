import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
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
import { targetPage, waitForRuleAction } from './pages';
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
        const choice = await confirmDraft(interaction, draft);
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

async function confirmDraft(interaction: ModalSubmitInteraction<'cached'> | ButtonInteraction<'cached'>, draft: RuleDraft) {
    const { guild, user } = interaction;
    const preview = rulePreview(draft);
    if (!preview) {
        const next = draft.current.enableVerification ? 'Use `/verifyall` to sync existing members.' : 'Enable verification in `/config`.';
        await interaction.editReply(`These rules are already saved. ${next}`);
        return;
    }
    let page = 0;
    let example = await preview.example(guild, user.id);
    const message = await interaction.editReply({ ...preview.render(page, example), files: preview.files });
    const attachments = preview.files.length ? message.attachments.map(({ id }) => ({ id })) : undefined;
    const render = () => ({ ...preview.render(page, example), attachments });

    const expires = Date.now() + 10 * 60 * 1000;
    while (true) {
        const choice = await waitForRuleAction(message, user.id, expires);
        if (!choice) break;
        if (!canManageVerification(choice) || choice.guild.id !== guild.id) {
            await choice.update({ ...clear, content: denied });
            return;
        }
        if (choice.isButton() && choice.customId === 'saveRules') {
            await choice.deferUpdate();
            return choice;
        }
        const next = targetPage(choice.customId, page, preview.pageCount);
        if (next !== undefined) {
            page = next;
            await choice.update(render());
            continue;
        }
        if (!choice.isUserSelectMenu() || choice.customId !== 'ruleExample') {
            await choice.update({ ...clear, content: 'Cancelled. No rules changed.' });
            return;
        }
        await choice.deferUpdate();
        example = await preview.example(guild, user.id, choice.values[0]);
        await choice.editReply(render());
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
