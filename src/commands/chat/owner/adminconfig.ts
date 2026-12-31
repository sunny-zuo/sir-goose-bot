import {
    MessageFlags,
    ApplicationCommandOption,
    ApplicationCommandOptionType,
    ChatInputCommandInteraction,
    CommandInteractionOptionResolver,
    EmbedBuilder,
    inlineCode,
} from 'discord.js';
import Client from '#src/Client';
import { ChatCommand } from '../ChatCommand';
import type { AdminConfigEntry } from '#models/adminConfig.model';
import { DEFAULT_VERIFICATION_MODE, VERIFICATION_APP_KEY, verificationModeStatus } from '#services/verificationSettings';
import { AdminConfigCache } from '#util/adminConfigCache';
import { logger } from '#util/logger';

function configDetails(config?: AdminConfigEntry) {
    if (!config) return [];
    const updated = `Updated: <t:${Math.floor(config.updatedAt.getTime() / 1000)}:R>`;
    return config.comment ? [`Comment: *${config.comment}*`, updated] : [updated];
}

export class AdminConfig extends ChatCommand {
    private static options: ApplicationCommandOption[] = [
        {
            name: 'view',
            description: 'Display all current admin configuration flags',
            type: ApplicationCommandOptionType.Subcommand,
        },
        {
            name: 'set',
            description: 'Create or update an admin configuration flag',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: 'key',
                    description: 'The configuration key to set',
                    type: ApplicationCommandOptionType.String,
                    required: true,
                },
                {
                    name: 'value',
                    description: 'The configuration value to set',
                    type: ApplicationCommandOptionType.String,
                    required: true,
                },
                {
                    name: 'comment',
                    description: 'Optional comment describing this configuration',
                    type: ApplicationCommandOptionType.String,
                    required: false,
                },
            ],
        },
        {
            name: 'delete',
            description: 'Remove an admin configuration flag',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: 'key',
                    description: 'The configuration key to delete',
                    type: ApplicationCommandOptionType.String,
                    required: true,
                },
            ],
        },
    ];

    constructor(client: Client) {
        super(client, {
            name: 'adminconfig',
            description: 'Manage admin configuration flags',
            category: 'Owner',
            options: AdminConfig.options,
            isSlashCommand: true,
            isTextCommand: false,
            ownerOnly: true,
            displayHelp: false,
        });
    }

    async execute(
        interaction: ChatInputCommandInteraction,
        args: Omit<CommandInteractionOptionResolver, 'getMessage' | 'getFocused'>
    ): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const subcommand = args.getSubcommand();
        try {
            // Deleting the setting restores the Waterloo app for everyone.
            const signIn =
                args.getString('key') === VERIFICATION_APP_KEY
                    ? verificationModeStatus(subcommand === 'delete' ? DEFAULT_VERIFICATION_MODE : args.getString('value', true))
                    : null;
            if (signIn?.error) {
                await interaction.editReply(`Sign-in hasn’t changed. ${signIn.error}`);
                return;
            }

            switch (subcommand) {
                case 'view':
                    await this.handleView(interaction);
                    break;
                case 'set':
                    await this.handleSet(interaction, args, signIn?.description);
                    break;
                case 'delete':
                    await this.handleDelete(interaction, args, signIn?.description);
                    break;
                default:
                    await interaction.editReply({ content: 'Unknown subcommand.' });
                    logger.warn(`Unknown subcommand ${subcommand} for adminconfig command`);
            }
        } catch (error) {
            logger.error(error, `Error executing adminconfig ${subcommand} command`);
            const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred.';

            await interaction.followUp({
                embeds: [new EmbedBuilder().setColor('Red').setDescription(`Unexpected Error: ${errorMessage}`)],
                flags: MessageFlags.Ephemeral,
            });
        }
    }

    private async handleView(interaction: ChatInputCommandInteraction): Promise<void> {
        const { [VERIFICATION_APP_KEY]: signIn, ...configs } = await AdminConfigCache.getAllConfigs();
        const mode = signIn?.value ?? DEFAULT_VERIFICATION_MODE;
        const { description, error } = verificationModeStatus(mode);
        const embed = new EmbedBuilder()
            .setTitle('Admin configuration')
            .setColor(error ? 'Yellow' : 'Blue')
            .setDescription(
                [
                    `**${VERIFICATION_APP_KEY}**  ${inlineCode(mode)}${signIn ? '' : ' (default)'}`,
                    error ?? description,
                    ...configDetails(signIn),
                ].join('\n')
            )
            .setTimestamp();

        for (const key of Object.keys(configs).sort()) {
            const config = configs[key];
            const value = [`Value: ${inlineCode(config.value)}`, ...configDetails(config)].join('\n');
            embed.addFields({ name: key, value });
        }
        await interaction.editReply({ embeds: [embed] });
    }

    private async handleSet(
        interaction: ChatInputCommandInteraction,
        args: Omit<CommandInteractionOptionResolver, 'getMessage' | 'getFocused'>,
        description?: string
    ): Promise<void> {
        const key = args.getString('key', true);
        const value = args.getString('value', true);
        const comment = args.getString('comment', false);

        // validate key format (alphanumeric, underscores, hyphens)
        if (!/^[a-zA-Z0-9_-]+$/.test(key)) {
            await interaction.editReply({
                embeds: [
                    new EmbedBuilder()
                        .setDescription(
                            `The key ${inlineCode(
                                key
                            )} is invalid. Configuration key must contain only alphanumeric characters, underscores, and hyphens.`
                        )
                        .setColor('Red'),
                ],
            });
            return;
        }

        // check if this is an update or new config
        const configs = await AdminConfigCache.getAllConfigs();
        const { value: prevValue, comment: prevComment } = configs[key] ?? {};
        const isUpdate = prevValue !== undefined;

        await AdminConfigCache.setConfig(key, value, comment ?? prevComment);
        logger.info({
            configUpdate: {
                message: `Admin config ${isUpdate ? 'updated' : 'created'}: ${key} = ${value} ${comment ? `(${comment})` : ''}`,
                key,
                value,
                comment,
                prevValue,
            },
            user: interaction.user.id,
        });

        const embed = new EmbedBuilder()
            .setTitle(`Configuration ${isUpdate ? 'Updated' : 'Created'}`)
            .setColor(isUpdate ? 'DarkGreen' : 'Green')
            .setTimestamp()
            .addFields(
                { name: 'Key', value: `\`${key}\``, inline: true },
                { name: 'Value', value: `\`${value}\``, inline: true },
                { name: 'Action', value: isUpdate ? 'Updated' : 'Created', inline: true }
            );

        if (description) embed.setDescription(description);
        if (comment) {
            embed.addFields({ name: 'Comment', value: comment, inline: false });
        }
        if (isUpdate && prevValue !== value) {
            embed.addFields({ name: 'Previous Value', value: `\`${prevValue}\``, inline: false });
        }

        await interaction.editReply({ embeds: [embed] });
    }

    private async handleDelete(
        interaction: ChatInputCommandInteraction,
        args: Omit<CommandInteractionOptionResolver, 'getMessage' | 'getFocused'>,
        description?: string
    ): Promise<void> {
        const key = args.getString('key', true);

        // first, check if the config exists
        const existingValue = await AdminConfigCache.getConfig(key);
        if (existingValue === null) {
            await interaction.editReply({
                embeds: [new EmbedBuilder().setDescription(`Configuration key \`${key}\` does not exist.`).setColor('Red')],
            });
            return;
        }

        await AdminConfigCache.deleteConfig(key);
        logger.info({
            configUpdate: {
                message: `Admin config deleted: ${key} (old value: ${existingValue})`,
                key,
                prevValue: existingValue,
            },
            user: interaction.user.id,
        });

        const embed = new EmbedBuilder()
            .setTitle('Configuration Deleted')
            .setDescription(description ?? null)
            .setColor('DarkRed')
            .setTimestamp()
            .addFields(
                { name: 'Key', value: `\`${key}\``, inline: true },
                { name: 'Previous Value', value: `\`${existingValue}\``, inline: true }
            );

        await interaction.editReply({ embeds: [embed] });
    }
}
