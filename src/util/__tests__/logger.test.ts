import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { RESTJSONErrorCodes } from 'discord.js';
import { createLogger, fileOutput } from '#util/logger';

function capture() {
    const sink = new PassThrough();
    const events: Record<string, unknown>[] = [];
    sink.on('data', (chunk: Buffer) => {
        if (chunk.length) events.push(JSON.parse(chunk.toString()));
    });
    return { sink, events };
}

it('keeps server context and safe categories without logging Discord requests, tokens or stack traces', async () => {
    const file = capture();
    const stderr = capture();
    const output = fileOutput(file.sink, stderr.sink);
    const log = createLogger(output);
    const err = Object.assign(new Error('private error'), {
        code: RESTJSONErrorCodes.MissingPermissions,
        url: 'https://example.com/private-link',
        requestBody: { content: 'private text', headers: { authorization: 'private token' } },
    });
    log.error({ err, server: 'CS Club', action: 'add', applied: 2 }, 'Verification role update failed');
    log.warn({ err: { name: 'private-name', code: 'private-code' } }, 'Could not complete request');
    await new Promise<void>((resolve) => log.flush(() => resolve()));
    expect(file.events).toEqual([
        expect.objectContaining({
            err: 'missing_permissions',
            server: 'CS Club',
            applied: 2,
            time: expect.stringMatching(/Z$/),
            release: expect.any(String),
        }),
        expect.objectContaining({ err: 'unknown' }),
    ]);
    expect(JSON.stringify(file.events)).not.toMatch(/private|stack|requestBody/i);
    expect(stderr.events).toHaveLength(0);
    expect(output.available()).toBe(true);
});

it.each(['open', 'write'])('switches once to sanitized stderr after a file %s error', async (failure) => {
    const file =
        failure === 'open'
            ? createWriteStream(join(tmpdir(), randomUUID(), 'private.log'))
            : new Writable({
                  write(_chunk, _encoding, done) {
                      done(new Error('private disk error'));
                  },
              });
    const stderr = capture();
    const output = fileOutput(file, stderr.sink);
    const log = createLogger(output);
    const failed = new Promise((resolve) => file.once('error', resolve));
    log.info('First event');
    await new Promise<void>((resolve) => log.flush(() => resolve()));
    await failed;
    file.emit('error', new Error('private second error'));
    log.error({ err: new Error('private user data') }, 'Could not start sign-in');
    expect(output.available()).toBe(false);
    expect(stderr.events).toHaveLength(3);
    expect(stderr.events[0].msg).toContain('stderr');
    expect(stderr.events[1].msg).toBe('First event');
    expect(stderr.events[2]).toMatchObject({ err: 'unknown', msg: 'Could not start sign-in' });
    expect(JSON.stringify(stderr.events)).not.toContain('private');
});

it('bounds queued data when the file stops draining', () => {
    const blocked = new Writable({
        write() {
            /* Stalled destination */
        },
    });
    const output = fileOutput(blocked, new PassThrough());
    for (let i = 0; i < 3000; i++) output.write('x'.repeat(1024));
    expect(blocked.writableLength).toBeLessThanOrEqual(1024 * 1024);
    blocked.destroy();
});
