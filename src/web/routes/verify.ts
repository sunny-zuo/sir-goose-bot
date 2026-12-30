import express from 'express';
import { LINK_LIFETIME_MS, startSignIn } from '#services/verificationLinks';

const router = express.Router();

export const browserCookie = '__Host-sir-goose';
export const cookieOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;
export const invalidLink =
    'This verification link has expired or is no longer valid. Run /verify in Discord for a new link, or /reverify if you’ve already linked your account.';
export const missingSettings =
    'Verification is not configured correctly. Please notify the support server (https://discord.gg/KHByMmrrw2).';

router.get('/:link', async (req, res) => {
    const { TENANT_ID, CLIENT_ID, SERVER_URI } = process.env;
    if (!TENANT_ID || !CLIENT_ID || !SERVER_URI || !process.env.CLIENT_SECRET) {
        res.send(missingSettings);
        return;
    }

    const session = await startSignIn(req.params.link);
    if (!session) {
        res.send(invalidLink);
        return;
    }

    const url = new URL(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/authorize`);
    url.search = new URLSearchParams({
        client_id: CLIENT_ID,
        response_type: 'code',
        redirect_uri: `${SERVER_URI}/authorize`,
        response_mode: 'query',
        scope: 'offline_access user.read',
        state: session.state,
    }).toString();

    res.cookie(browserCookie, session.browser, { ...cookieOptions, maxAge: LINK_LIFETIME_MS });
    res.redirect(url.href);
});

export default router;
