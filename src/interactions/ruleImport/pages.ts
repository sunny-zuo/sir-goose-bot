import { ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordjsErrorCodes, Message } from 'discord.js';
import type { ruleChanges } from './changes';

// Leave room for the member simulation and any roles the bot will stop managing.
// Keep each rule together, even when one rule is too large for Discord.
export function rulePages({ changes, unverified }: ReturnType<typeof ruleChanges>, label: 'rules' | 'rule changes') {
    const pages: string[] = [];
    let entries: string[] = [];
    let overflow = false;
    function entry(title: string, detail: string, limit: number) {
        const text = `**${title}**  ${detail}`;
        if (text.length <= limit) return text;
        overflow = true;
        return `**${title}**  See the attached file.`;
    }

    for (const change of changes) {
        const text = entry(change.label, change.detail, 1400);
        if (entries.length === 5 || [...entries, text].join('\n\n').length > 1400) {
            pages.push(entries.join('\n\n'));
            entries = [];
        }
        entries.push(text);
    }
    if (entries.length || unverified) pages.push(entries.join('\n\n'));

    const extra = unverified && entry('Unverified roles', unverified, 450);
    const summaries = pages.map((page, index) => {
        const heading = pages.length > 1 ? `**Page ${index + 1} of ${pages.length}** · ${changes.length} ${label}` : '';
        return [heading, page, extra].filter(Boolean).join('\n\n');
    });
    return { pages: summaries, overflow };
}

export function pageButtons(page: number, count: number) {
    if (count < 2) return [];
    const row = new ActionRowBuilder<ButtonBuilder>();
    function button(label: string, disabled: boolean, id = label) {
        row.addComponents(
            new ButtonBuilder().setCustomId(`rulePage${id}`).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled)
        );
    }
    button('Next', page === count - 1);
    button('Prev', page === 0, 'Previous');
    if (count > 3) {
        button('First', page === 0);
        button('Last', page === count - 1);
    }
    return [row];
}

export function targetPage(id: string, page: number, count: number) {
    switch (id) {
        case 'rulePageFirst':
            return 0;
        case 'rulePagePrevious':
            return Math.max(0, page - 1);
        case 'rulePageNext':
            return Math.min(count - 1, page + 1);
        case 'rulePageLast':
            return count - 1;
    }
}

export function waitForRuleAction(message: Message, userId: string, expires: number, filter?: (id: string) => boolean) {
    const time = expires - Date.now();
    if (time <= 0) return null;
    return message
        .awaitMessageComponent({
            time,
            filter: (i) => i.user.id === userId && (!filter || filter(i.customId)),
        })
        .catch((error) => {
            if (error.code !== DiscordjsErrorCodes.InteractionCollectorError) throw error;
            return null;
        });
}
