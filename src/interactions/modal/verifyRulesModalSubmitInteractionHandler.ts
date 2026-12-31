import type { ModalSubmitInteraction } from 'discord.js';
import type Client from '#src/Client';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { reviewRuleImport } from '../ruleImport/review';
import type { ModalSubmitInteractionHandler } from './modalInteractionHandler';

export class VerifyRulesModalSubmitInteractionHandler implements ModalSubmitInteractionHandler {
    readonly customId = 'verifyRulesModal';
    readonly userPermissions: bigint[] = VERIFICATION_ADMIN_PERMISSIONS;

    constructor(readonly client: Client) {}

    execute(interaction: ModalSubmitInteraction) {
        return reviewRuleImport(interaction);
    }
}
