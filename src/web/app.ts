import express, { Express } from 'express';
import path from 'path';
import pinoHttp from 'pino-http';
import { logger } from '#util/logger';
import Client from '#src/Client';
import indexRouter from './routes/index';
import verifyRouter from './routes/verify';

declare module 'express-serve-static-core' {
    interface Request {
        client: Client;
    }
}

export class WebApp {
    app: Express;
    client: Client;

    constructor(client: Client) {
        const app = express();
        this.app = app;
        this.client = client;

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
            req.client = this.client;
            res.set('Referrer-Policy', 'no-referrer');
            next();
        });

        app.use(express.static(path.join(process.cwd(), 'src', 'web', 'public')));

        app.use((_req, res, next) => {
            res.set('Cache-Control', 'no-store');
            next();
        });
        app.use('/', indexRouter);
        app.use('/verify', verifyRouter);
    }

    init(): void {
        const port = process.env.PORT ?? 5000;
        this.app.listen(port, (error) => {
            if (error) return logger.error(error, 'Could not start the verification server');
            logger.info(`Web app is listening on port ${port}`);
        });
    }
}
