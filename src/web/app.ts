import { once } from 'node:events';
import type { ListenOptions } from 'node:net';
import { register } from '@prometheus-io/client';
import express from 'express';
import path from 'path';
import pinoHttp from 'pino-http';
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

    // Paths, query strings and headers can all carry verification credentials.
    app.use(
        pinoHttp({
            logger,
            serializers: {
                req: (req) => ({ method: req.method }),
                res: (res) => ({ statusCode: res.statusCode }),
            },
        })
    );

    app.use((req, res, next) => {
        req.client = client;
        res.set('Referrer-Policy', 'no-referrer');
        next();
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
    logger.info({ address: server.address() }, 'Verification server is listening');
    return server;
}

// Metrics are optional. Bind them only after verification has its port.
export function startMetricsServer(): void {
    const metrics = express();
    metrics.get('/metrics', async (_req, res) => {
        res.set('Content-Type', register.contentType);
        res.end(await register.metrics());
    });
    metrics.listen(8080, (error) => {
        if (error) return logger.error(error, 'Could not start the metrics server');
        logger.info('Prometheus metrics server listening on port 8080');
    });
}
