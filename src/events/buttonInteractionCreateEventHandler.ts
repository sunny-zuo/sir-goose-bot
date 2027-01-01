import { MessageFlags, Collection, Interaction, EmbedBuilder } from 'discord.js';
import ButtonInteractionHandlers from '../interactions/button';
import { ButtonInteractionHandler } from '../interactions/button/buttonInteractionHandler';
import Client from '#src/Client';
import { logger } from '#util/logger';

export class ButtonInteractionCreateEventHandler {
    readonly eventName = 'interactionCreate';
    readonly buttonInteractionHandlers = new Collection<string, ButtonInteractionHandler>();

    constructor(readonly client: Client) {
        for (const InteractionHandler of ButtonInteractionHandlers) {
            const interactionHandler = new InteractionHandler(client);
            this.buttonInteractionHandlers.set(interactionHandler.customId, interactionHandler);
        }
    }

    async execute(interaction: Interaction): Promise<void> {
        if (!interaction.isButton()) return;

        const [interactionName, args] = interaction.customId.split('|');

        const handler = this.buttonInteractionHandlers.get(interactionName);

        if (handler) {
            const userLimit = handler.cooldown.checkLimit(interaction.user.id);
            if (!userLimit.blocked) {
                handler.execute(interaction, args).catch((e) => {
                    logger.error({ err: e, server: interaction.guild?.name }, 'Button interaction failed');
                });
            } else {
                const embed = new EmbedBuilder()
                    .setTitle('Rate Limited')
                    .setColor('Red')
                    .setDescription(
                        handler.limitMessage ??
                            `You can only interact with this button type ${handler.cooldown.maxUses} time(s) every ${handler.cooldown.seconds} seconds. Please try again in ${userLimit.secondsUntilReset} seconds.`
                    )
                    .setTimestamp();

                await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
            }
        }
    }
}
