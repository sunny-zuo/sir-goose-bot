import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    ChatInputCommandInteraction,
    InteractionEditReplyOptions,
    ModalSubmitInteraction,
} from 'discord.js';
import { catchUnknownMessage, waitForButton } from '#util/message';
import { overrideAccessError } from './verifyOverrideAccess';

export function overrideButtons(...buttons: ButtonBuilder[]) {
    const cancel = new ButtonBuilder().setCustomId('verifyoverrideCancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary);
    return new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons, cancel);
}

export function clearOverridePrompt(content: string) {
    return { content, embeds: [], components: [], attachments: [] };
}

export async function showOverridePrompt(
    interaction: ChatInputCommandInteraction | ModalSubmitInteraction | ButtonInteraction,
    prompt: InteractionEditReplyOptions
) {
    const message = await interaction.editReply({ content: null, attachments: [], ...prompt });
    const choice = await waitForButton(message, interaction.user.id, 10);
    if (!choice) {
        await interaction.editReply(clearOverridePrompt('Review expired. No changes were made.')).catch(catchUnknownMessage);
        return;
    }
    if (choice.customId === 'verifyoverrideCancel') {
        await choice.update(clearOverridePrompt('Review cancelled. No changes were made.'));
        return;
    }
    const error = await overrideAccessError(choice);
    if (error) {
        await choice.update(clearOverridePrompt(error));
        return;
    }
    if (choice.inCachedGuild()) return choice;
}

export async function reviewAgain(interaction: ButtonInteraction, content: string) {
    const review = new ButtonBuilder().setCustomId('verifyoverrideReview').setLabel('Review again').setStyle(ButtonStyle.Primary);
    const choice = await showOverridePrompt(interaction, {
        content,
        embeds: [],
        components: [overrideButtons(review)],
    });
    if (choice?.customId !== 'verifyoverrideReview') return;
    await choice.deferUpdate();
    return choice;
}
