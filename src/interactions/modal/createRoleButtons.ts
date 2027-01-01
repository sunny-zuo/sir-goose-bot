import type { ModalSubmitInteraction } from 'discord.js';
import type Client from '#src/Client';
import { openEditor } from '../buttonRoles/editor';
import { CREATE_ROLES_MODAL, selectedRoles, submittedMessage } from '../buttonRoles/forms';
import { initialRows } from '../buttonRoles/layout';
import { BUTTON_ROLE_PERMISSIONS } from '../buttonRoles/posts';
import type { ModalSubmitInteractionHandler } from './modalInteractionHandler';

export class CreateRoleButtons implements ModalSubmitInteractionHandler {
    readonly customId = CREATE_ROLES_MODAL;
    readonly userPermissions = BUTTON_ROLE_PERMISSIONS;

    constructor(readonly client: Client) {}

    execute(interaction: ModalSubmitInteraction) {
        return openEditor(interaction, {
            rows: initialRows(selectedRoles(interaction.fields)),
            message: submittedMessage(interaction.fields),
        });
    }
}
