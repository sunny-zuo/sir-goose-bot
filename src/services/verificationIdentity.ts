import UserModel, { User } from '#models/user.model';
import VerificationOverrideModel, { OverrideScope, VerificationOverride } from '#models/verificationOverride.model';
import { IdentitySources, microsoftEntranceYear, Profile, resolveIdentity } from '#src/verification/identity';
import { lookupCustomImport } from './customImports';

export function verifiedProfile(user: User | null): Profile | null {
    if (
        !user?.verified ||
        !user.uwid?.trim() ||
        !user.department?.trim() ||
        !user.o365CreatedDate ||
        !(user.o365CreatedDate.getTime() > 0)
    ) {
        return null;
    }
    return { department: user.department, entranceYear: microsoftEntranceYear(user.o365CreatedDate) };
}

function attributes(override?: VerificationOverride): Partial<Profile> | undefined {
    if (!override) return undefined;
    return { department: override.department, entranceYear: override.o365CreatedDate?.getUTCFullYear() };
}

export type GuildOverrideChange = { kind: 'create'; values: Partial<Profile> } | { kind: 'delete'; id: string };

export async function loadIdentity(discordId: string, guildId: string, change?: GuildOverrideChange) {
    const [user, overrides] = await Promise.all([
        UserModel.findOne({ discordId }).select('-refreshToken').lean(),
        VerificationOverrideModel.find({
            discordId,
            $or: [{ guildId, scope: OverrideScope.GUILD }, { scope: OverrideScope.GLOBAL }],
            deleted: { $exists: false },
        })
            .sort({ createdAt: -1, _id: -1 })
            .lean(),
    ]);

    const guildOverride = overrides.find(
        (o) => o.scope === OverrideScope.GUILD && !(change?.kind === 'delete' && o._id.toString() === change.id)
    );
    const globalOverride = overrides.find((o) => o.scope === OverrideScope.GLOBAL);
    const profile = verifiedProfile(user);
    const sources: IdentitySources = {
        profile,
        customImport: profile && user?.uwid ? lookupCustomImport(user.uwid) : undefined,
        globalOverride: attributes(globalOverride),
        guildOverride: change?.kind === 'create' ? change.values : attributes(guildOverride),
    };

    return { user, guildOverride, identity: resolveIdentity(sources) };
}
