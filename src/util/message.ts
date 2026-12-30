import {
    Message,
    ComponentType,
    DiscordjsErrorCodes,
    CommandInteraction,
    InteractionReplyOptions,
    ButtonInteraction,
    MessageContextMenuCommandInteraction,
    MessageReplyOptions,
    DiscordAPIError,
    UserContextMenuCommandInteraction,
} from 'discord.js';

export async function sendReply(
    interaction: Message | CommandInteraction | ButtonInteraction,
    message: InteractionReplyOptions & MessageReplyOptions,
    isDeferred = false
): Promise<void> {
    if (isMessage(interaction)) {
        await interaction.reply(message);
    } else if (isDeferred) {
        await interaction.editReply(message);
    } else {
        await interaction.reply(message);
    }
}

export async function sendEphemeralReply(
    interaction: Message | CommandInteraction | ButtonInteraction | MessageContextMenuCommandInteraction,
    message: InteractionReplyOptions & MessageReplyOptions,
    deletionSeconds = 30,
    isDeferred = false
): Promise<void> {
    if (isMessage(interaction)) {
        await interaction.reply(message).then((sentMessage) => {
            setTimeout(async () => {
                // we ignore the delete error as it isn't something we can feasibly handle
                await sentMessage.delete().catch(() => undefined);
            }, deletionSeconds * 1000);
        });
    } else if (isDeferred) {
        await interaction.editReply(message);
    } else {
        await interaction.reply({ ...message, ephemeral: true });
    }
}

export function isMessage(
    interaction: Message | CommandInteraction | ButtonInteraction | MessageContextMenuCommandInteraction | UserContextMenuCommandInteraction
): interaction is Message {
    return (interaction as Message).author !== undefined;
}

export function catchUnknownMessage(e: unknown) {
    if (e instanceof DiscordAPIError && e.message === 'Unknown Message') {
        // do nothing if we get an "Unknown Message", this is probably caused by the message
        // being deleted by the user so it doesn't matter that the edit failed
    } else {
        throw e;
    }
}

// A message-scoped prompt accepts a button from the requesting user only.
// Expiration or deletion ends the prompt. Let real Discord errors reach the caller.
export function waitForButton(message: Message, userId: string, minutes = 5) {
    return message
        .awaitMessageComponent({
            componentType: ComponentType.Button,
            time: minutes * 60 * 1000,
            filter: (i) => i.user.id === userId,
        })
        .catch((error) => {
            if (error.code !== DiscordjsErrorCodes.InteractionCollectorError) throw error;
            return null;
        });
}
