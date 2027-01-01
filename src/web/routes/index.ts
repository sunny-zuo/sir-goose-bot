import express from 'express';
import { logger } from '#util/logger';
import { recordCallback, recordEntry, recordRedirect, recordSignIn, type SignInResult } from '#src/observability/metrics';
import { claimSignIn, saveVerifiedProfile, startSignIn } from '#services/verificationLinks';
import { settingsForAttempt } from '#services/verificationSettings';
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
    const attempt = await startSignIn(req.params.link);
    if (!attempt) {
        recordEntry('invalid_link');
        return res.send(verificationPage('invalidLink'));
    }
    if (attempt.kind === 'configuration') {
        recordEntry('configuration');
        return res.status(503).send(verificationPage('configuration'));
    }
    res.redirect(microsoftSignInUrl(attempt.settings, attempt));
    recordRedirect(attempt.settings.app);
});

router.get('/authorize', async (req, res) => {
    const { code, state, error } = req.query;
    const attempt = typeof state === 'string' ? await claimSignIn(state) : null;
    if (!attempt) {
        recordEntry('invalid_state');
        return res.send(verificationPage('invalidLink'));
    }

    // Trust the app recorded when the link opened, including after an owner switch.
    const settings = settingsForAttempt(attempt.clientId);
    const issuer = settings?.app ?? 'unknown';
    const started = performance.now();
    const { previouslyVerified } = attempt;
    recordCallback(issuer);

    function observe(result: SignInResult) {
        recordSignIn(issuer, result, previouslyVerified);
        logger.info({ issuer, result, durationMs: Math.round(performance.now() - started) }, 'Microsoft sign-in');
    }
    function finish(result: Exclude<SignInResult, 'linked'>, page: Parameters<typeof verificationPage>[0], status = 200) {
        observe(result);
        return res.status(status).send(verificationPage(page));
    }

    if (error === 'access_denied') return finish('cancelled', 'cancelled');
    if (error === 'temporarily_unavailable' || error === 'server_error') return finish('provider_error', 'microsoftUnavailable', 503);
    if (error !== undefined) return finish('provider_error', 'microsoftError');
    if (typeof code !== 'string' || !code) return finish('interrupted', 'interrupted');
    if (!settings) return finish('configuration', 'configuration', 503);

    const profile = await microsoftProfile(settings, code, attempt).catch(() => 'unexpected' as const);
    if (profile === 'incomplete') return finish('incomplete', 'incomplete');
    if (typeof profile === 'string') return finish(profile, 'unavailable', 503);
    const saved = await saveVerifiedProfile(attempt.linkHash, profile).catch(() => null);
    if (saved === null) return finish('save_failed', 'unavailable', 503);
    if (!saved) return finish('stale', 'invalidLink');
    observe('linked');
    // Polling the receipt must never replay the callback or start a second sync.
    res.redirect(303, startRoleCheck(req.client, attempt.discordId, attempt.requestedGuildId));
});

router.get('/verified', (_req, res) => res.send(verificationPage('result')));

router.get('/verified/status', (req, res) => {
    const result = readResult(req.headers.authorization);
    if (!result) return res.status(404).end();
    res.json(result);
});

router.use((_error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    // Express closes a partially sent response and prints the forwarded error.
    if (res.headersSent) return next(new Error('Verification response interrupted'));
    const stage = req.route?.path === '/authorize' ? 'claim_failed' : req.route?.path === '/verify/:link' ? 'start_failed' : undefined;
    if (stage) recordEntry(stage);
    logger.error({ stage }, 'Could not complete verification');
    res.status(503).send(verificationPage('unavailable'));
});

export default router;
