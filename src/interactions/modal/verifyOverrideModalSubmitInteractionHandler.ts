import type { ModalSubmitInteraction } from 'discord.js';
import type Client from '#src/Client';
import { beginOverride } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideAccess';
import { reviewOverride } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideCreate';
import { overrideFormId, readOverrideForm } from '#commands/chat/verification/verifyOverrideFlows/verifyOverrideForm';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { logger } from '#util/logger';
import { catchUnknownMessage } from '#util/message';
import type { ModalSubmitInteractionHandler } from './modalInteractionHandler';

export class VerifyOverrideModalSubmitInteractionHandler implements ModalSubmitInteractionHandler {
    readonly customId = overrideFormId;
    readonly userPermissions = VERIFICATION_ADMIN_PERMISSIONS;

    constructor(readonly client: Client) {}

    async execute(interaction: ModalSubmitInteraction): Promise<void> {
        const guild = await beginOverride(interaction);
        if (!guild) return;
        try {
            const draft = readOverrideForm(interaction.fields);
            if (!draft.success) {
                await interaction.editReply(draft.error);
                return;
            }
            await reviewOverride(interaction, guild, draft.value);
        } catch (error) {
            logger.error({ err: error, server: interaction.guild?.name }, 'Could not process server override');
            await interaction
                .editReply({
                    content: 'I couldn’t finish this request. Check your changes with `/verifyoverride list` before trying again.',
                    embeds: [],
                    components: [],
                    attachments: [],
                })
                .catch(catchUnknownMessage);
        }
    }
}
