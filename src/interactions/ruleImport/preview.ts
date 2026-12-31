import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, Guild, UserSelectMenuBuilder, userMention } from 'discord.js';
import type { RolePlan } from '#src/verification/roles';
import type { RuleDraft } from '#services/ruleImport';
import { previewRuleChange } from '#services/roleAssignmentService';
import { describeProblem, roleMentions } from '#util/roleMessages';
import { ruleChanges } from './changes';
import { pageButtons, rulePages } from './pages';

function outcome({ selection, desired }: RolePlan) {
    switch (selection.kind) {
        case 'matched':
            return `Rule #${selection.ruleIndex + 1} · ${roleMentions(desired, 6)}`;
        case 'unverified':
            return desired.length ? `Unverified · ${roleMentions(desired, 6)}` : 'No unverified roles';
        case 'no-match':
            return 'No match';
        case 'no-verified-rules':
            return 'No roles for verified members';
    }
}

async function memberExample(guild: Guild, draft: RuleDraft, requesterId: string, targetId: string) {
    const result = await previewRuleChange(guild, requesterId, draft, targetId);
    if (!result.success) return describeProblem(result);
    const { before, after } = result.value;
    const lines = [];
    const current = before && outcome(before);
    const proposed = outcome(after);
    if (current && current !== proposed) {
        lines.push(`Current  ·  ${current}`, `Proposed  ·  ${proposed}`);
    } else {
        lines.push(proposed);
    }
    const { add, remove } = after;
    if (add.length) lines.push(`**Would add**  ${roleMentions(add, 6)}`);
    if (remove.length) lines.push(`**Would remove**  ${roleMentions(remove, 6)}`);
    if (!add.length && !remove.length) lines.push('No role changes on sync.');
    return lines.join('\n');
}

function changesFile({ changes, unverified }: ReturnType<typeof ruleChanges>, available: RuleDraft['available']) {
    const rows = changes.map(({ label, detail }) => `${label}  ${detail}`);
    if (unverified) rows.push(`Unverified roles  ${unverified}`);
    const text = rows.join('\n\n').replace(/<@&(\d+)>/g, (_, id) => `@${available.get(id)?.name ?? 'Deleted role'} (${id})`);
    return { name: 'rule-changes.txt', attachment: Buffer.from(text) };
}

export function rulePreview(draft: RuleDraft) {
    const restoring = 'restore' in draft.source;
    const { current, rules, released } = draft;
    const changes = ruleChanges(current.verificationRules, rules);
    const { pages, overflow } = rulePages(changes, 'rule changes');
    if (!pages.length) return null;

    let intro = '';
    const fallback = rules.rules.findIndex((row) => row.matchType === 'anything' && row.yearMatch === 'all');
    if (fallback !== -1 && fallback < rules.rules.length - 1) {
        intro = `**Rule #${fallback + 1} matches every verified member.** Later rules will never apply.`;
    } else if (!rules.rules.length) {
        intro = 'Only unverified roles are configured.';
    } else if (rules.rules.length > 1) {
        intro = 'Only the first matching rule applies.';
    }

    let release = '';
    if (released.length) {
        const roles = roleMentions(released.map((role) => role.id));
        release = `**No longer managed**  ${roles}\nMembers keep these roles by default.`;
    }
    const title = restoring ? 'Review previous rules' : 'Review rule changes';
    const footer = current.enableVerification
        ? 'Roles change on the next sync, which can remove manually assigned roles.'
        : 'Verification is off. Enable it in /config when you’re ready.';

    const picker = new UserSelectMenuBuilder().setCustomId('ruleExample').setPlaceholder('Test with another member');
    const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId('saveRules')
            .setStyle(ButtonStyle.Success)
            .setLabel(restoring ? 'Restore rules' : 'Save rules'),
        new ButtonBuilder().setCustomId('cancelRules').setStyle(ButtonStyle.Secondary).setLabel('Cancel')
    );
    const controls = current.enableVerification
        ? [new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(picker), actions]
        : [actions];
    return {
        files: pages.length > 1 || overflow ? [changesFile(changes, draft.available)] : [],
        pageCount: pages.length,
        async example(guild: Guild, requesterId: string, targetId = requesterId) {
            const details = await memberExample(guild, draft, requesterId, targetId);
            return `**Simulated roles for ${userMention(targetId)}**\n${details}`;
        },
        render(page: number, example: string) {
            const embed = new EmbedBuilder()
                .setTitle(title)
                .setColor('Blue')
                .setDescription([intro, pages[page], release, example].filter(Boolean).join('\n\n'))
                .setFooter({ text: footer });
            return { embeds: [embed], components: [...pageButtons(page, pages.length), ...controls], allowedMentions: { parse: [] } };
        },
    };
}
