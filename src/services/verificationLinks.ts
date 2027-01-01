import { hash, randomBytes } from 'node:crypto';
import { recordEntry } from '#src/observability/metrics';
import UserModel, { User } from '#models/user.model';
import { settingsForUser, verificationMode } from './verificationSettings';

const LINK_LIFETIME_MS = 6 * 60 * 60 * 1000;
// A new tab needs its own Microsoft sign-in. Bound the space used by abandoned attempts.
const MAX_PENDING_ATTEMPTS = 8;
const token = () => randomBytes(32).toString('base64url');
const tokenFormat = /^[\w-]{43}$/;

// Check the issue time again on every use, including the final profile write.
// A TTL index here would delete the whole user, not just the link.
function activeRequest() {
    return { verifyRequestedAt: { $gt: new Date(Date.now() - LINK_LIFETIME_MS) } };
}

export async function issueVerificationLink(discordId: string, guildId?: string): Promise<string> {
    const settings = settingsForUser(await verificationMode(), discordId);
    if (!settings) throw new Error('Verification is not configured');
    const link = token();
    await UserModel.updateOne(
        { discordId },
        {
            $set: {
                verifyRequestedAt: new Date(),
                verifyRequestedServerId: guildId ?? '-1',
                verifyLinkHash: hash('sha256', link),
            },
            $unset: { verifyAttempts: 1 },
            $setOnInsert: { verified: false },
        },
        { upsert: true }
    );
    recordEntry('link_issued');
    return `${settings.origin}/verify/${link}`;
}

export async function startSignIn(link: string) {
    if (!tokenFormat.test(link)) return null;

    const verifyLinkHash = hash('sha256', link);
    const mode = await verificationMode();
    // Only the owner trial needs a lookup. Trust the link's Discord account,
    // never an app or user supplied in the browser.
    const user = mode === 'owner' ? await UserModel.findOne({ verifyLinkHash }).select('discordId').lean() : null;
    const settings = settingsForUser(mode, user?.discordId);
    if (!settings) return { kind: 'configuration' } as const;

    const state = token();
    const verifier = token();
    const attempt = { stateHash: hash('sha256', state), verifier, clientId: settings.params.client_id };
    const result = await UserModel.updateOne(
        { verifyLinkHash, ...activeRequest() },
        {
            $set: { verifiedClickedAt: new Date() },
            $push: { verifyAttempts: { $each: [attempt], $slice: -MAX_PENDING_ATTEMPTS } },
        }
    );
    return result.matchedCount ? { kind: 'redirect' as const, settings, state, challenge: hash('sha256', verifier, 'base64url') } : null;
}

// Claim only this callback. A cancellation or a failed exchange leaves the DM link
// usable, and an overlapping callback cannot exchange the same state twice.
export async function claimSignIn(state: string) {
    if (!tokenFormat.test(state)) return null;

    const stateHash = hash('sha256', state);
    const user = await UserModel.findOneAndUpdate(
        { 'verifyAttempts.stateHash': stateHash, ...activeRequest() },
        { $pull: { verifyAttempts: { stateHash } } },
        { returnDocument: 'before' }
    )
        .select('discordId verifyLinkHash verifyAttempts verifyRequestedServerId verified')
        .lean();
    const attempt = user?.verifyAttempts?.find((item) => item.stateHash === stateHash);
    if (!user?.verifyLinkHash || !attempt) return null;
    return {
        discordId: user.discordId,
        linkHash: user.verifyLinkHash,
        previouslyVerified: user.verified === true,
        verifier: attempt.verifier,
        clientId: attempt.clientId,
        requestedGuildId: user.verifyRequestedServerId === '-1' ? undefined : user.verifyRequestedServerId,
    };
}

export async function saveVerifiedProfile(linkHash: string, profile: User): Promise<boolean> {
    // Never inherit optional fields from a previous Waterloo account.
    const unset: Record<string, 1> = { verifyLinkHash: 1, verifyAttempts: 1 };
    for (const key of ['givenName', 'surname', 'refreshToken', 'refreshTokenClientId'] as const) {
        if (!profile[key]) unset[key] = 1;
    }

    // A replacement, expiry or another tab can win while Microsoft is responding.
    const result = await UserModel.updateOne(
        { discordId: profile.discordId, verifyLinkHash: linkHash, ...activeRequest() },
        { $set: profile, $unset: unset }
    );
    return result.matchedCount === 1;
}
