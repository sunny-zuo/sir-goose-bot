import { ApplicationCommandOptionType, ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';
import type Client from '#src/Client';
import { openEditor } from '#src/interactions/buttonRoles/editor';
import { createForm } from '#src/interactions/buttonRoles/forms';
import { BUTTON_ROLE_PERMISSIONS } from '#src/interactions/buttonRoles/posts';
import { ChatCommand } from '../ChatCommand';

export class ButtonRole extends ChatCommand {
    constructor(client: Client) {
        super(client, {
            name: 'buttonrole',
            description: 'Create or edit buttons that let members add and remove their own roles.',
            category: 'Utility',
            isTextCommand: false,
            options: [
                {
                    name: 'create',
                    description: 'Pick roles and preview the buttons before posting.',
                    type: ApplicationCommandOptionType.Subcommand,
                },
                {
                    name: 'edit',
                    description: 'Edit a role post by message link or ID.',
                    type: ApplicationCommandOptionType.Subcommand,
                    options: [
                        {
                            name: 'message_id',
                            description: 'The link or ID of a role post from Sir Goose.',
                            type: ApplicationCommandOptionType.String,
                            required: true,
                        },
                    ],
                },
            ],
            guildOnly: true,
            examples: ['create', 'edit 123456789012345678'],
            clientPermissions: [PermissionFlagsBits.ManageRoles],
            userPermissions: BUTTON_ROLE_PERMISSIONS,
            cooldownSeconds: 600,
            cooldownMaxUses: 12,
        });
    }

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        if (interaction.options.getSubcommand() === 'create') {
            await interaction.showModal(createForm());
            return;
        }
        const input = interaction.options.getString('message_id', true).trim();
        const messageId = input.match(/\/channels\/\d+\/\d+\/(\d+)\/?(?:\?.*)?$/)?.[1] ?? input;
        await openEditor(interaction, messageId);
    }
}
