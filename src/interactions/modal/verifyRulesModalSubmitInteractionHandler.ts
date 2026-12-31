import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import Client from '#src/Client';
import { EmbedBuilder, MessageFlags, ModalSubmitInteraction } from 'discord.js';
import { ModalSubmitInteractionHandler } from './modalInteractionHandler';
import GuildConfigModel from '#models/guildConfig.model';
import { offerBulkSync } from '#commands/chat/verification/verifyall';
import { parseRuleSet } from '#util/verificationRules';
import { AdminConfigCache } from '#util/adminConfigCache';
import { logger } from '#util/logger';
import { releasedRoles } from '#services/guildRoleRules';
import { roleMentions } from '#util/roleMessages';

export class VerifyRulesModalSubmitInteractionHandler implements ModalSubmitInteractionHandler {
    readonly client: Client;
    readonly customId = 'verifyRulesModal';
    readonly userPermissions: bigint[] = VERIFICATION_ADMIN_PERMISSIONS;

    constructor(client: Client) {
        this.client = client;
    }

    async execute(interaction: ModalSubmitInteraction): Promise<void> {
        if (!interaction.inCachedGuild()) return;
        if (!interaction.member.permissions.has(VERIFICATION_ADMIN_PERMISSIONS)) {
            await interaction.reply({
                content: 'You need Manage Server and Manage Roles for the whole server. No rules changed.',
                flags: MessageFlags.Ephemeral,
            });
            return;
        }
        await interaction.deferReply();

        const { guild } = interaction;
        const inputs = await Promise.all([
            guild.roles.fetch(),
            AdminConfigCache.getConfig(AdminConfigCache.FLAGS.ENABLE_UNVERIFIED_RULES, 'true'),
            GuildConfigModel.findOne({ guildId: guild.id }),
        ]).catch((error) => {
            logger.error(error, 'Could not load verification rule import settings');
            return null;
        });
        if (!inputs) {
            await interaction.editReply('I couldn’t load the verification settings. No rules changed. Please try again later.');
            return;
        }

        const [roles, flag, existing] = inputs;
        const result = parseRuleSet(
            interaction.fields.getTextInputValue('ruleStringInput'),
            roles,
            flag === 'true',
            existing?.verificationRules
        );
        if (!result.success) {
            await interaction.editReply({
                embeds: [new EmbedBuilder().setColor('Red').setTitle('Verification rule import failed').setDescription(result.error)],
            });
            return;
        }

        const { rules, managed } = result.value;
        const released = releasedRoles(existing, managed, roles);
        // Use a fresh document so a failed save cannot mutate the cached rules.
        const config = existing ?? new GuildConfigModel({ guildId: guild.id });
        config.verificationRules = rules;
        await config.save();

        if (!config.enableVerification) {
            let description = 'Rules saved. Turn on verification with `/config`.';
            if (released.length) {
                const names = roleMentions(released.map((role) => role.id));
                const pronoun = released.length === 1 ? 'it' : 'them';
                description += `\n\nSir Goose will no longer add or remove ${names} during verification. Members who have ${pronoun} keep ${pronoun}.`;
            }
            await interaction.editReply({ embeds: [new EmbedBuilder().setColor('Blue').setDescription(description)] });
            return;
        }
        await offerBulkSync(interaction, released);
    }
}
