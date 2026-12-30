import { hash, randomBytes } from 'node:crypto';
import UserModel from '#models/user.model';

export const LINK_LIFETIME_MS = 6 * 60 * 60 * 1000;
const token = () => randomBytes(32).toString('base64url');
const tokenFormat = /^[\w-]{43}$/;

// Check the issue time again on every use, including the final profile write.
// A TTL index here would delete the whole user, not just the link.
function activeRequest() {
    return { verifyRequestedAt: { $gt: new Date(Date.now() - LINK_LIFETIME_MS) } };
}

export async function issueVerificationLink(discordId: string, guildId?: string): Promise<string> {
    if (!process.env.SERVER_URI) throw new Error('Verification URL is unset');
    const link = token();
    const url = new URL(`/verify/${link}`, process.env.SERVER_URI);
    await UserModel.updateOne(
        { discordId },
        {
            $set: {
                verifyRequestedAt: new Date(),
                verifyRequestedServerId: guildId ?? '-1',
                verifyLinkHash: hash('sha256', link),
            },
            $unset: { verifyStateHash: 1 },
            $setOnInsert: { verified: false },
        },
        { upsert: true }
    );
    return url.href;
}

export async function startSignIn(link: string) {
    if (!tokenFormat.test(link)) return null;

    // Microsoft receives the state. Only the initiating browser gets the cookie.
    const state = token();
    const browser = token();
    const result = await UserModel.updateOne(
        { verifyLinkHash: hash('sha256', link), ...activeRequest() },
        { $set: { verifiedClickedAt: new Date(), verifyStateHash: stateHash(state, browser) } }
    );
    return result.matchedCount ? { state, browser } : null;
}

function stateHash(state: string, browser: string): string {
    return hash('sha256', `${state}.${browser}`);
}

export function pendingSignIn(state: string, browser: string) {
    return { verifyStateHash: stateHash(state, browser), ...activeRequest() };
}
