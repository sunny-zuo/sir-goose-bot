import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    ChatInputCommandInteraction,
    codeBlock,
    CollapsibleBuilder,
    FileBuilder,
    MessageFlags,
    TextDisplayBuilder,
} from 'discord.js';
import type { GuildConfig } from '#models/guildConfig.model';
import { fetchRuleSettings } from '#services/ruleImport';
import { logger } from '#util/logger';
import { serializeVerificationRules } from '#util/verificationRules';
import { ruleChanges, summarizeRules } from './changes';

export async function showVerificationRules(interaction: ButtonInteraction | ChatInputCommandInteraction) {
    if (!interaction.guild) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const settings = await fetchRuleSettings(interaction.guild).catch((error) => {
        logger.error({ guildId: interaction.guildId, error: error?.name }, 'Could not load verification rules');
        return null;
    });
    await interaction.editReply(
        settings ? verificationRulesMessage(settings.current) : 'I couldn’t load this server’s rules. Try `/verifyrules` again.'
    );
}

export function verificationRulesMessage(config: GuildConfig) {
    const rules = config.verificationRules;
    const json = serializeVerificationRules(rules);
    const options = { flags: MessageFlags.IsComponentsV2 as const, allowedMentions: { parse: [] }, files: undefined };
    const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open rule builder').setURL('https://sebot.sunnyzuo.com/'),
        new ButtonBuilder().setStyle(ButtonStyle.Primary).setLabel('Update Rules').setCustomId('verifyRules')
    );
    if (config.previousVerificationRules) {
        actions.addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel('Restore previous').setCustomId('verifyRules|restore')
        );
    }
    if (!rules || !json) {
        const setup = new TextDisplayBuilder().setContent(
            '## Set up verification roles\nCreate dedicated roles in Discord, then choose who gets them in the rule builder. Export your rules and select **Update Rules** to preview them here.'
        );
        return { ...options, components: [setup, actions] };
    }

    const lines = ['## Verification rules'];
    if (!config.enableVerification) lines.push('Verification is off. Enable it in `/config`.');
    if (rules.rules.length > 1) lines.push('Only the first matching rule applies.');
    const rows = ruleChanges(undefined, rules);
    const { visible, hidden } = summarizeRules(rows);
    lines.push(...visible);
    if (hidden) {
        const prefix = visible.length ? `…and ${hidden} more. ` : '';
        lines.push(`${prefix}Import the JSON into the builder to see all rules.`);
    }
    const summary = lines.join('\n');
    const display = new TextDisplayBuilder().setContent(summary);
    const copy = codeBlock(json);
    // Discord counts all text displays, including collapsed content, toward the same limit.
    if (summary.length + copy.length <= 4000 && !json.includes('```')) {
        const exportRules = new CollapsibleBuilder().addItems((item) =>
            item
                .setLabel('Show JSON')
                .setDescription('Copy into the rule builder to edit')
                .addTextDisplayComponents((text) => text.setContent(copy))
        );
        return { ...options, components: [display, exportRules, actions] };
    }
    const name = 'verification-rules.json';
    const file = new FileBuilder().setURL(`attachment://${name}`);
    return { ...options, components: [display, file, actions], files: [{ attachment: Buffer.from(json), name }] };
}
