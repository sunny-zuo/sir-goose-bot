import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import {
    ChatInputCommandInteraction,
    PermissionsBitField,
    ApplicationCommandOption,
    ApplicationCommandOptionType,
    CommandInteractionOptionResolver,
} from 'discord.js';
import { ChatCommand } from '../ChatCommand';
import Client from '#src/Client';
import { beginOverride } from './verifyOverrideFlows/verifyOverrideAccess';
import { handleViewOverride } from './verifyOverrideFlows/verifyOverrideView';
import { handleDeleteOverride } from './verifyOverrideFlows/verifyOverrideDelete';
import { handleCreateOverride } from './verifyOverrideFlows/verifyOverrideCreate';
import { handleListOverrides } from './verifyOverrideFlows/verifyOverrideList';
import { logger } from '#util/logger';

export class VerifyOverride extends ChatCommand {
    private static readonly options: ApplicationCommandOption[] = [
        {
            name: 'create',
            description: 'Override the department or year used for verification for selected users.',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: 'user',
                    description: 'User to override verification data for',
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
                {
                    name: 'department',
                    maxLength: 100,
                    description: '[Optional] The verification department to set for the chosen user.',
                    type: ApplicationCommandOptionType.String,
                    required: false,
                },
                {
                    name: 'entranceyear',
                    description: '[Optional] The entrance year to set for the chosen user.',
                    type: ApplicationCommandOptionType.Number,
                    minValue: 2000,
                    // intentionally cap at 3 years in the future to make it more clear that it is entrance year
                    maxValue: new Date().getFullYear() + 3,
                    required: false,
                },
            ],
        },
        {
            name: 'view',
            description: 'View the existing verification override for a specific user.',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: 'user',
                    description: 'User to view override for.',
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
            ],
        },
        {
            name: 'delete',
            description: 'Delete an existing verification override for a user.',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: 'user',
                    description: 'User to delete override for.',
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
            ],
        },
        {
            name: 'list',
            description: 'List all verification overrides in this server.',
            type: ApplicationCommandOptionType.Subcommand,
        },
    ];

    constructor(client: Client) {
        super(client, {
            name: 'verifyoverride',
            description: 'Manually override the department and/or entrance year of a user for verification purposes.',
            category: 'Admin',
            options: VerifyOverride.options,
            guildOnly: true,
            isTextCommand: false,
            clientPermissions: [PermissionsBitField.Flags.ManageRoles],
            userPermissions: VERIFICATION_ADMIN_PERMISSIONS,
        });
    }

    async execute(
        interaction: ChatInputCommandInteraction,
        args: Omit<CommandInteractionOptionResolver, 'getMessage' | 'getFocused'>
    ): Promise<void> {
        const guild = await beginOverride(interaction);
        if (!guild) return;

        const subcommand = args.getSubcommand();
        switch (subcommand) {
            case 'create': {
                const users = [args.getUser('user', true)];
                const customDept = args.getString('department')?.trim() || undefined;
                const customYear = args.getNumber('entranceyear');
                if (customYear !== null && !Number.isInteger(customYear)) {
                    await interaction.editReply('Please enter a whole entrance year.');
                    return;
                }

                await handleCreateOverride(interaction, users, customDept, customYear?.toString());
                break;
            }
            case 'view': {
                const targetUser = args.getUser('user', true);
                await handleViewOverride(interaction, targetUser, guild);
                break;
            }
            case 'delete': {
                const targetUser = args.getUser('user', true);
                await handleDeleteOverride(interaction, targetUser, guild);
                break;
            }
            case 'list': {
                await handleListOverrides(interaction, guild);
                break;
            }
            default:
                logger.error(args.data, 'Invalid subcommand provided for verifyoverride');
        }
    }
}
