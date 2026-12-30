import express from 'express';
import { assignAllRoles } from '#services/roleAssignmentService';
import { claimSignIn, saveVerifiedProfile, startSignIn } from '#services/verificationLinks';
import { verificationSettings } from '#services/verificationSettings';
import { microsoftProfile, microsoftSignInUrl } from '../microsoft';

const router = express.Router();

const invalidLink =
    'This link has expired, was already used, or was replaced. Run /verify in Discord to check your roles or get a new link. Use /reverify if you need to sign in again.';
const missingSettings = 'Verification is not configured correctly. Please notify the support server (https://discord.gg/KHByMmrrw2).';
const retry = 'In a few minutes, return to Discord and select Verify again. For help, visit https://discord.gg/KHByMmrrw2';

// Express otherwise runs the GET handlers for link previews that only request headers.
router.head(['/verify/:link', '/authorize'], (_req, res) => res.sendStatus(204));

router.get('/verify/:link', async (req, res) => {
    const settings = verificationSettings();
    if (!settings) return res.status(503).send(missingSettings);

    const attempt = await startSignIn(req.params.link);
    if (!attempt) return res.send(invalidLink);
    res.redirect(microsoftSignInUrl(settings, attempt));
});

router.get('/authorize', async (req, res) => {
    const { code, state, error } = req.query;
    const settings = verificationSettings();
    if (!settings) return res.status(503).send(missingSettings);
    if (typeof state !== 'string') return res.send(invalidLink);

    const attempt = await claimSignIn(state);
    if (!attempt) return res.send(invalidLink);
    if (error === 'access_denied') {
        return res.send('Sign-in was cancelled. Return to Discord and select Verify to try again.');
    }
    if (error === 'temporarily_unavailable' || error === 'server_error') {
        return res.status(503).send(`Microsoft sign-in is temporarily unavailable. ${retry}`);
    }
    if (error !== undefined) return res.send(`Microsoft couldn’t complete sign-in. ${retry}`);
    if (typeof code !== 'string' || !code) {
        return res.send('Sign-in was interrupted. Return to Discord and select Verify to try again.');
    }

    const profile = await microsoftProfile(settings, code, attempt);
    if (!profile) {
        return res.send(
            'Microsoft returned an incomplete Waterloo profile. Your account link and roles are unchanged. Try again later or contact support.'
        );
    }
    if (!(await saveVerifiedProfile(attempt.linkHash, profile))) return res.send(invalidLink);

    // Refreshing the result must not replay the callback or start a second role sync.
    res.redirect(303, '/verified');
    try {
        await assignAllRoles(req.client, profile.discordId);
    } catch (error) {
        req.log.error(error, 'Could not synchronize roles after account linking');
    }
});

router.get('/verified', (_req, res) => {
    res.send(
        'Your Waterloo account is linked. You can return to Discord. Roles may take a moment to update. If a role is missing, run /verify in that server.'
    );
});

router.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    req.log.error({ error: error instanceof Error ? error.name : 'Unknown error' }, 'Could not complete verification');
    res.status(503).send(`Verification is temporarily unavailable. ${retry}`);
});

export default router;
