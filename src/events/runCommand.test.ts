import type { Interaction } from 'discord.js';
import type Client from '#src/Client';
import { readMetric } from '#src/observability/__tests__/readMetric';
import { logger } from '#util/logger';
import { ChatInputCommandInteractionCreateEventHandler } from './chatInputCommandInteractionCreateEventHandler';

jest.mock('#util/logger', () => ({ logger: { debug: jest.fn(), error: jest.fn() } }));

it('counts rejected commands at dispatch while ignoring permission denials', async () => {
    const command = {
        name: 'demo',
        enabled: true,
        isSlashCommand: true,
        isRateLimited: () => false,
        checkCommandPermissions: jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
        execute: jest.fn().mockRejectedValueOnce(new Error('private')).mockResolvedValue(undefined),
    };
    const client = { chatCommands: new Map([['demo', command]]) } as unknown as Client;
    const handler = new ChatInputCommandInteractionCreateEventHandler(client);
    const interaction = {
        commandName: 'demo',
        isChatInputCommand: () => true,
        options: { text: 'private' },
        user: { id: 'private' },
        guild: { name: 'CS Club' },
    } as unknown as Interaction;
    await handler.execute(interaction);
    expect(command.execute).not.toHaveBeenCalled();
    expect(await readMetric('command_errors_total', { kind: 'slash' })).toBe(0);
    await handler.execute(interaction);
    await handler.execute(interaction);
    expect(command.execute).toHaveBeenCalledTimes(2);
    expect(await readMetric('command_errors_total', { kind: 'slash' })).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
        { kind: 'slash', command: 'demo', server: 'CS Club', err: expect.any(Error) },
        'Command failed'
    );
});
