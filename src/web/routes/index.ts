import express from 'express';
import { claimSignIn, saveVerifiedProfile, startSignIn } from '#services/verificationLinks';
import { verificationSettings } from '#services/verificationSettings';
import { microsoftProfile, microsoftSignInUrl } from '../microsoft';
import { verificationPage } from '../verificationPage';
import { readResult, startRoleCheck } from '../verificationResults';

const router = express.Router();

router.use((_req, res, next) => {
    res.set(
        'Content-Security-Policy',
        "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"
    );
    next();
});

// Express otherwise runs the GET handlers for link previews that only request headers.
router.head(['/verify/:link', '/authorize'], (_req, res) => res.sendStatus(204));

router.get('/verify/:link', async (req, res) => {
    const settings = verificationSettings();
    if (!settings) return res.status(503).send(verificationPage('configuration'));

    const attempt = await startSignIn(req.params.link);
    if (!attempt) return res.send(verificationPage('invalidLink'));
    res.redirect(microsoftSignInUrl(settings, attempt));
});

router.get('/authorize', async (req, res) => {
    const { code, state, error } = req.query;
    const settings = verificationSettings();
    if (!settings) return res.status(503).send(verificationPage('configuration'));
    if (typeof state !== 'string') return res.send(verificationPage('invalidLink'));

    const attempt = await claimSignIn(state);
    if (!attempt) return res.send(verificationPage('invalidLink'));
    if (error === 'access_denied') {
        return res.send(verificationPage('cancelled'));
    }
    if (error === 'temporarily_unavailable' || error === 'server_error') {
        return res.status(503).send(verificationPage('microsoftUnavailable'));
    }
    if (error !== undefined) return res.send(verificationPage('microsoftError'));
    if (typeof code !== 'string' || !code) {
        return res.send(verificationPage('interrupted'));
    }

    const profile = await microsoftProfile(settings, code, attempt);
    if (!profile) return res.send(verificationPage('incomplete'));
    if (!(await saveVerifiedProfile(attempt.linkHash, profile))) return res.send(verificationPage('invalidLink'));

    // Refreshing the result must not replay the callback or start a second role sync.
    res.redirect(303, startRoleCheck(req.client, attempt.discordId, attempt.requestedGuildId));
});

router.get('/verified', (_req, res) => res.send(verificationPage('result')));

router.get('/verified/status', (req, res) => {
    const result = readResult(req.headers.authorization);
    if (!result) return res.status(404).end();
    res.json(result);
});

router.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    req.log.error({ error: error instanceof Error ? error.name : 'Unknown error' }, 'Could not complete verification');
    res.status(503).send(verificationPage('unavailable'));
});

export default router;
