import { createWriteStream } from 'node:fs';
import type { Writable } from 'node:stream';
import pino from 'pino';
import { errorCategory } from './errorCategory';

const commit = process.env.GIT_COMMIT;
const release = commit && /^[0-9a-f]{7,64}$/i.test(commit) ? commit.slice(0, 7) : 'unknown';
const options = {
    base: { release },
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: { err: errorCategory },
};

// A broken bind mount must not take verification down. Switch once, leaving
// the same sanitized events available via Docker until the next restart.
export function fileOutput(file: Writable, fallback: Writable) {
    let output = file;
    function useFallback() {
        if (output === fallback) return;
        output = fallback;
        fallback.write(
            JSON.stringify({ time: new Date(), level: 40, release, msg: 'Cannot write app.log. Using stderr until restart.' }) + '\n'
        );
    }
    file.on('error', useFallback);

    // A write can fail before the stream emits its error event. Preserve
    // the failed line, including a fatal startup message just before exit.
    function write(line: string, done?: () => void) {
        if (output === fallback) return fallback.write(line, done);
        return file.write(line, (error) => {
            if (!error) return done?.();
            useFallback();
            fallback.write(line, done);
        });
    }
    return {
        available: () => output === file,
        flush: (done: () => void) => write('', done),
        write(line: string) {
            // Cap the queue if a destination stops draining.
            if (output.writableLength < 1024 * 1024) write(line);
        },
    };
}

const destination =
    process.env.NODE_ENV === 'production'
        ? fileOutput(createWriteStream('./logs/app.log', { flags: 'a', mode: 0o600 }), process.stderr)
        : undefined;

export function createLogger(output: pino.DestinationStream) {
    return pino(options, output);
}

export const logger = createLogger(destination ?? pino.transport({ target: 'pino-pretty' }));
export const fileLogAvailable = () => destination?.available() ?? false;
