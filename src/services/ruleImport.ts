import { isDeepStrictEqual } from 'node:util';
import type { Collection, Guild, Role } from 'discord.js';
import { Error as MongoError } from 'mongoose';
import GuildConfigModel, { GuildConfig } from '#models/guildConfig.model';
import type { Result } from '#types/index';
import type { RoleData, VerificationRules } from '#types/Verification';
import { parseRuleSet, serializeVerificationRules } from '#util/verificationRules';
import { configuredRoles, prepareRules } from '#src/verification/roles';
import { releasedRoles } from './guildRoleRules';

export type RuleDraft = {
    current: GuildConfig;
    available: Collection<string, Role>;
    text: string;
    rules: VerificationRules;
    released: RoleData[];
};

export async function reviewRules(guild: Guild, source: { text: string } | { restore: true }): Promise<Result<RuleDraft, string>> {
    const [stored, available] = await Promise.all([GuildConfigModel.findOne({ guildId: guild.id }).lean(), guild.roles.fetch()]);
    const current = stored ?? new GuildConfigModel({ guildId: guild.id }).toObject();
    let text: string;
    let restoreIds: string[] | undefined;
    if ('restore' in source) {
        const previous = current.previousVerificationRules;
        if (!previous) return { success: false, error: 'There’s no previous version to restore.' };
        // The saved snapshot uses IDs. Follow renames, but never substitute a new role with the same name.
        const targets = configuredRoles(previous);
        restoreIds = targets.map((role) => role.id);
        for (const role of targets) {
            const live = available.get(role.id);
            if (!live)
                return { success: false, error: 'A role in the previous version was deleted. Update the rules in the builder instead.' };
            role.name = live.name;
        }
        text = serializeVerificationRules(previous);
    } else {
        text = source.text;
    }
    const parsed = parseRuleSet(text, available, current.verificationRules);
    if (!parsed.success) return parsed;
    const { rules, managed } = parsed.value;
    if (
        restoreIds &&
        !isDeepStrictEqual(
            restoreIds,
            configuredRoles(rules).map((role) => role.id)
        )
    ) {
        return { success: false, error: 'The previous role names no longer point to the same roles. Check them in the builder.' };
    }
    return { success: true, value: { current, available, text, rules, released: releasedRoles(current, managed, available) } };
}

export async function saveRules(guild: Guild, draft: RuleDraft): Promise<GuildConfig | null> {
    const [stored, available] = await Promise.all([GuildConfigModel.findOne({ guildId: guild.id }), guild.roles.fetch()]);
    if (stored?.updatedAt?.getTime() !== draft.current.updatedAt?.getTime()) return null;

    // Re-resolve the same bytes, including role permissions and IDs. Never download a second time.
    const parsed = parseRuleSet(draft.text, available, stored?.verificationRules);
    if (!parsed.success || !isDeepStrictEqual(parsed.value.rules, draft.rules)) return null;
    const released = releasedRoles(draft.current, parsed.value.managed, available);
    if (!isDeepStrictEqual(released, draft.released)) return null;

    // Keep one restorable version, even when the next import repairs broken rules.
    const config = stored ?? new GuildConfigModel({ guildId: guild.id });
    if (prepareRules(draft.current.verificationRules).success) config.previousVerificationRules = draft.current.verificationRules;
    config.verificationRules = draft.rules;
    // Mongoose includes this revision in the update filter, so a second
    // confirmation cannot overwrite a newer save while Discord is responding.
    if (stored?.updatedAt) config.$where = { updatedAt: stored.updatedAt };
    try {
        return await config.save();
    } catch (error) {
        if (error instanceof MongoError.DocumentNotFoundError || error instanceof MongoError.VersionError) return null;
        throw error;
    }
}
