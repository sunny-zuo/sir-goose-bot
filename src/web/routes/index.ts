import express from 'express';
import path from 'node:path';
import { fetchJson } from '#util/fetchJson';
import { pendingSignIn } from '#services/verificationLinks';
import { browserCookie, cookieOptions, invalidLink, missingSettings } from './verify';
import UserModel, { User } from '#models/user.model';
import { verifiedProfile } from '#services/verificationIdentity';
import { assignAllRoles } from '#services/roleAssignmentService';

const router = express.Router();

router.get('/', (req, res) => {
    res.sendFile(path.join(process.cwd(), 'src', 'web', 'public', 'index.html'));
});

router.get('/authorize', authorize);

type MicrosoftToken = { access_token?: string; refresh_token?: string };
type MicrosoftProfile = Partial<Record<'userPrincipalName' | 'givenName' | 'surname' | 'department' | 'createdDateTime', string>>;

async function microsoftProfile(code: string) {
    const { TENANT_ID, CLIENT_ID, CLIENT_SECRET, SERVER_URI } = process.env;
    if (!TENANT_ID || !CLIENT_ID || !CLIENT_SECRET || !SERVER_URI) throw new Error(missingSettings);

    const { access_token, refresh_token } = await fetchJson<MicrosoftToken>(
        `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`,
        {
            method: 'POST',
            body: new URLSearchParams({
                client_id: CLIENT_ID,
                scope: 'user.read offline_access',
                redirect_uri: `${SERVER_URI}/authorize`,
                grant_type: 'authorization_code',
                client_secret: CLIENT_SECRET,
                code,
            }),
        }
    );
    if (typeof access_token !== 'string' || !access_token) throw new Error('Microsoft returned no access token');

    const data = await fetchJson<MicrosoftProfile>(
        'https://graph.microsoft.com/v1.0/me?$select=department,createdDateTime,userPrincipalName,givenName,surname',
        { headers: { Authorization: `Bearer ${access_token}` } }
    );
    return { ...data, refreshToken: refresh_token };
}

export async function authorize(req: express.Request, res: express.Response) {
    const { code, state } = req.query;
    const prefix = `${browserCookie}=`;
    const browser = req.headers.cookie
        ?.split(/;\s*/)
        .find((cookie) => cookie.startsWith(prefix))
        ?.slice(prefix.length);
    if (!browser || typeof state !== 'string' || !state) {
        res.send(
            'Open the verification link and finish signing in using the same browser with cookies enabled. You can request a new link with /verify or /reverify.'
        );
        return;
    }

    const pending = await UserModel.findOne(pendingSignIn(state, browser)).select('discordId').lean();
    if (!pending) {
        res.send(invalidLink);
        return;
    }

    res.clearCookie(browserCookie, cookieOptions);
    if (typeof code !== 'string' || !code) {
        res.send('Sign-in was cancelled or interrupted. Reopen the verification link in Discord to try again.');
        return;
    }

    const { discordId } = pending;
    try {
        const { userPrincipalName, givenName, surname, department, createdDateTime, refreshToken } = await microsoftProfile(code);
        const profile: User = {
            discordId,
            verified: true,
            verifiedAt: new Date(),
            uwid:
                typeof userPrincipalName === 'string' && /^[^@\s]+@[^@\s]+$/.test(userPrincipalName)
                    ? userPrincipalName.replace(/@uwaterloo\.ca$/i, '')
                    : undefined,
            department: typeof department === 'string' ? department.trim() : undefined,
            o365CreatedDate: typeof createdDateTime === 'string' ? new Date(createdDateTime) : undefined,
        };
        if (!verifiedProfile(profile)) {
            res.send(
                'Microsoft returned an incomplete Waterloo profile. Your account link and roles are unchanged. Try again later or contact support.'
            );
            return;
        }

        // A new linked account must not inherit the previous account's names or token.
        const optional = { givenName, surname, refreshToken };
        const unset: Record<string, 1> = {};
        for (const key of ['givenName', 'surname', 'refreshToken'] as const) {
            const value = optional[key];
            if (typeof value === 'string' && value.trim()) profile[key] = value;
            else unset[key] = 1;
        }
        // A replacement, expiry or another callback can win while Graph is responding.
        const result = await UserModel.updateOne(
            { _id: pending._id, ...pendingSignIn(state, browser) },
            { $set: profile, $unset: { ...unset, verifyLinkHash: 1, verifyStateHash: 1 } }
        );
        if (!result.matchedCount) {
            res.send(invalidLink);
            return;
        }
    } catch (error) {
        req.log.error({ error: error instanceof Error ? error.name : 'Unknown error' }, 'Could not complete Microsoft verification');
        res.send(
            `We ran into an error verifying your account. Please try again later or join the support server for help: https://discord.gg/KHByMmrrw2`
        );
        return;
    }

    // A saved profile completes sign-in. Discord can take much longer than the browser request.
    res.send("You've been verified successfully! You can close this window and return to Discord.");
    try {
        await assignAllRoles(req.client, discordId);
    } catch (error) {
        req.log.error(error, 'Could not synchronize roles after account linking');
    }
}

export default router;
