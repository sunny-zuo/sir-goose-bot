import { isDeepStrictEqual } from 'node:util';
import type { Collection, Guild, Role } from 'discord.js';
import { Error as MongoError } from 'mongoose';
import GuildConfigModel, { GuildConfig } from '#models/guildConfig.model';
import type { Result } from '#types/index';
import type { RoleData, VerificationRules } from '#types/Verification';
import { parseRuleSet } from '#util/verificationRules';
import { describeProblem } from '#util/roleMessages';
import { configuredRoles } from '#src/verification/roles';
import { guildRoleRules, releasedRoles } from './guildRoleRules';

type RuleSource = { text: string } | { restore: true };

export type RuleDraft = {
    current: GuildConfig;
    available: Collection<string, Role>;
    source: RuleSource;
    rules: VerificationRules;
    released: RoleData[];
};

export async function fetchRuleSettings(guild: Guild) {
    const [stored, available] = await Promise.all([GuildConfigModel.findOne({ guildId: guild.id }), guild.roles.fetch()]);
    const document = stored ?? new GuildConfigModel({ guildId: guild.id });
    // Discord can rename roles while verification is off. Refresh the detached
    // snapshot for display and recovery without writing to the database or cache.
    const current = document.toObject();
    for (const rules of [current.verificationRules, current.previousVerificationRules]) {
        for (const role of configuredRoles(rules)) {
            role.name = available.get(role.id)?.name ?? role.name;
        }
    }
    return { document, current, available };
}

function resolveRules(source: RuleSource, current: GuildConfig, available: RuleDraft['available']): ReturnType<typeof parseRuleSet> {
    if ('text' in source) return parseRuleSet(source.text, available, current.verificationRules);

    const previous = current.previousVerificationRules;
    if (!previous) return { success: false, error: 'There’s no previous version to restore.' };
    // Stored rules already have IDs. A new role with the same name cannot take over.
    const rules = { ...previous, renameType: current.verificationRules?.renameType, forceRename: current.verificationRules?.forceRename };
    const checked = guildRoleRules({ ...current, enableVerification: true, verificationRules: rules }, available);
    if (!checked.success) {
        const deleted = checked.error === 'unmanageable-roles' && checked.missing.length > 0;
        return {
            success: false,
            error: deleted
                ? 'A role in the previous version was deleted. Update the rules in the builder instead.'
                : describeProblem(checked),
        };
    }
    return { success: true, value: { rules, managed: checked.value.managed } };
}

export async function reviewRules(guild: Guild, source: RuleSource): Promise<Result<RuleDraft, string>> {
    const { current, available } = await fetchRuleSettings(guild);
    const parsed = resolveRules(source, current, available);
    if (!parsed.success) return parsed;
    const { rules, managed } = parsed.value;
    return { success: true, value: { current, available, source, rules, released: releasedRoles(current, managed, available) } };
}

export async function saveRules(guild: Guild, draft: RuleDraft): Promise<GuildConfig | null> {
    const { document, current, available } = await fetchRuleSettings(guild);
    if (current.updatedAt?.getTime() !== draft.current.updatedAt?.getTime()) return null;

    // Recheck the original input or saved IDs against fresh roles. Never download a second time.
    const parsed = resolveRules(draft.source, current, available);
    if (!parsed.success || !isDeepStrictEqual(parsed.value.rules, draft.rules)) return null;
    if (!isDeepStrictEqual(releasedRoles(current, parsed.value.managed, available), draft.released)) return null;

    // Repairing broken rules must not replace a usable backup with an unusable one.
    if (guildRoleRules({ ...current, enableVerification: true }, available).success) {
        document.previousVerificationRules = current.verificationRules;
    }
    document.verificationRules = parsed.value.rules;
    if (current.updatedAt) document.$where = { updatedAt: current.updatedAt };
    try {
        return await document.save();
    } catch (error) {
        if (error instanceof MongoError.DocumentNotFoundError || error instanceof MongoError.VersionError) return null;
        throw error;
    }
}
