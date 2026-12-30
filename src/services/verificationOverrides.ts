import type { HydratedDocument } from 'mongoose';
import VerificationOverrideModel, { OverrideScope, VerificationOverride } from '#models/verificationOverride.model';
import type { Profile } from '#src/verification/identity';

type Target = { scope: OverrideScope.GUILD; guildId: string } | { scope: OverrideScope.GLOBAL };

const newestFirst = { createdAt: -1, _id: -1 } as const;

export function findActiveOverride(target: Target, discordId: string) {
    return VerificationOverrideModel.findOne({ ...target, discordId, deleted: { $exists: false } }).sort(newestFirst);
}

export async function listGuildOverrides(guildId: string): Promise<VerificationOverride[]> {
    const active = await VerificationOverrideModel.find({ guildId, scope: OverrideScope.GUILD, deleted: { $exists: false } })
        .sort(newestFirst)
        .lean();

    // Older data may contain duplicates. Only the newest is used by view and assignment,
    // and Discord requires each menu option to have a unique value.
    const byMember = new Map<string, VerificationOverride>();
    for (const override of active) {
        if (!byMember.has(override.discordId)) byMember.set(override.discordId, override);
    }
    return [...byMember.values()];
}

// Serialize overlapping confirmations in the bot process. Do not require an index
// that existing databases with duplicate active overrides cannot build.
const pending = new Set<string>();

export async function createOverrides(
    target: Target,
    userIds: readonly string[],
    createdBy: string,
    values: Partial<Profile>
): Promise<boolean> {
    const guildId = target.scope === OverrideScope.GLOBAL ? 'GLOBAL' : target.guildId;
    const ids = [...new Set(userIds)];
    const keys = ids.map((id) => `${guildId}:${id}`);
    if (keys.some((key) => pending.has(key))) return false;
    for (const key of keys) pending.add(key);
    try {
        const existing = await VerificationOverrideModel.exists({ ...target, discordId: { $in: ids }, deleted: { $exists: false } });
        if (existing) return false;
        await VerificationOverrideModel.insertMany(
            ids.map((discordId) => ({
                discordId,
                guildId,
                createdBy,
                scope: target.scope,
                department: values.department,
                o365CreatedDate: values.entranceYear === undefined ? undefined : new Date(Date.UTC(values.entranceYear, 5)),
            }))
        );
        return true;
    } finally {
        for (const key of keys) pending.delete(key);
    }
}

export async function deleteOverride(override: HydratedDocument<VerificationOverride>, deletedBy: string): Promise<boolean> {
    const result = await VerificationOverrideModel.updateOne(
        { _id: override._id, deleted: { $exists: false } },
        { $set: { deleted: new Date(), deletedBy } }
    );
    return result.modifiedCount === 1;
}
