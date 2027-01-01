import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import type { ListenOptions } from 'node:net';
import express from 'express';
import path from 'node:path';
import { registry } from '#src/observability/metrics';
import { readiness, renderMetrics } from '#src/observability/runtime';
import { logger } from '#util/logger';
import type Client from '#src/Client';
import indexRouter from './routes/index';

declare module 'express-serve-static-core' {
    interface Request {
        client: Client;
    }
}

export async function startWebApp(client: Client, options: ListenOptions) {
    const app = express();

    // Paths, query strings and headers can all carry credentials. Log outcomes
    // in their handlers instead of recording inbound requests.
    app.use((req, res, next) => {
        req.client = client;
        res.set('Referrer-Policy', 'no-referrer');
        next();
    });

    app.get('/health', (_req, res) => {
        res.set('Cache-Control', 'no-store');
        const { discord, mongo } = readiness(client);
        if (!discord || !mongo) return res.status(503).end();
        res.type('text/plain').end('ok');
    });

    const token = process.env.METRICS_BEARER_TOKEN?.trim();
    const expected = token && Buffer.from('Bearer ' + token);
    app.get('/metrics', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!expected) return res.status(404).end();
        const auth = Buffer.from(req.headers.authorization ?? '');
        if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
            return res.set('WWW-Authenticate', 'Bearer').status(401).end();
        }
        try {
            const body = await renderMetrics(client);
            res.set('Content-Type', registry.contentType).end(body);
        } catch {
            logger.warn('Could not collect bot metrics');
            res.status(503).end();
        }
    });

    const web = path.join(process.cwd(), 'src', 'web');
    app.use('/verification-assets', express.static(path.join(web, 'verification-assets')));
    app.use(express.static(path.join(web, 'public')));

    app.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    app.use('/', indexRouter);

    const server = app.listen(options);
    await once(server, 'listening');
    logger.info({ metrics: Boolean(token) }, 'Verification server is listening');
    return server;
}
