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
import { canManageVerification } from '#util/verificationAccess';
import { catchUnknownMessage } from '#util/message';
import { ruleChanges } from './changes';
import { pageButtons, rulePages, targetPage, waitForRuleAction } from './pages';

export async function showVerificationRules(interaction: ButtonInteraction | ChatInputCommandInteraction) {
    if (!interaction.guild) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const settings = await fetchRuleSettings(interaction.guild).catch((error) => {
        logger.error({ guildId: interaction.guildId, error: error?.name }, 'Could not load verification rules');
        return null;
    });
    if (!settings) {
        await interaction.editReply('I couldn’t load this server’s rules. Try `/verifyrules` again.');
        return;
    }
    const { pages, footer, ...options } = verificationRulesMessage(settings.current);
    let page = 0;
    const render = (active: boolean) => ({
        components: [pages[page], ...(active ? pageButtons(page, pages.length) : []), ...footer],
        allowedMentions: { parse: [] },
    });
    const message = await interaction.editReply({ ...options, ...render(true) });
    if (pages.length < 2) return;

    const attachments = message.attachments.map(({ id }) => ({ id }));
    const expires = Date.now() + 10 * 60 * 1000;
    while (true) {
        // Update and restore have persistent handlers and must still work after paging expires.
        const choice = await waitForRuleAction(message, interaction.user.id, expires, (id) => id.startsWith('rulePage'));
        if (!choice) break;
        if (!canManageVerification(choice) || choice.guild.id !== interaction.guild.id) {
            await choice.update({ ...render(false), attachments });
            return;
        }
        page = targetPage(choice.customId, page, pages.length) ?? page;
        await choice.update({ ...render(true), attachments });
    }
    await interaction.editReply({ ...render(false), attachments }).catch(catchUnknownMessage);
}

export function verificationRulesMessage(config: GuildConfig) {
    const rules = config.verificationRules;
    const json = serializeVerificationRules(rules);
    const options = { flags: MessageFlags.IsComponentsV2 as const, files: undefined };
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
        return { ...options, pages: [setup], footer: [actions] };
    }

    const lines = ['## Verification rules'];
    if (!config.enableVerification) lines.push('Verification is off. Enable it in `/config`.');
    if (rules.rules.length > 1) lines.push('Only the first matching rule applies.');
    const { pages: summaries, overflow } = rulePages(ruleChanges(undefined, rules), 'rules');
    const heading = lines.join('\n') + '\n\n';
    const pages = summaries.map((summary) => new TextDisplayBuilder().setContent(heading + summary));
    const copy = codeBlock(json);
    // Discord counts all text displays, including collapsed content, toward the same limit.
    if (!overflow && !json.includes('```') && summaries.every((summary) => heading.length + summary.length + copy.length <= 4000)) {
        const exportRules = new CollapsibleBuilder().addItems((item) =>
            item
                .setLabel('Show JSON')
                .setDescription('Copy into the rule builder to edit')
                .addTextDisplayComponents((text) => text.setContent(copy))
        );
        return { ...options, pages, footer: [exportRules, actions] };
    }
    const name = 'verification-rules.json';
    const file = new FileBuilder().setURL(`attachment://${name}`);
    return { ...options, pages, footer: [file, actions], files: [{ attachment: Buffer.from(json), name }] };
}
