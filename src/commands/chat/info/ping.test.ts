import type { ChatInputCommandInteraction, Message } from 'discord.js';
import type Client from '#src/Client';
import { Ping } from './ping';

const ping = new Ping({ ws: { ping: 42 } } as Client);

it.each(['message', 'slash', 'slash without a message resource'])('edits the original %s response with both latencies', async (mode) => {
    const edit = jest.fn();
    const message = { createdTimestamp: 1040, edit };
    const reply = jest.fn().mockResolvedValue(mode === 'message' ? message : { resource: mode === 'slash' ? { message } : null });
    const fetchReply = jest.fn().mockResolvedValue(message);
    const interaction = { createdTimestamp: 1000, reply, fetchReply, author: mode === 'message' ? {} : undefined };
    await ping.execute(interaction as unknown as Message | ChatInputCommandInteraction);

    if (mode === 'message') expect(reply.mock.calls[0][0]).not.toHaveProperty('withResponse');
    else expect(reply.mock.calls[0][0].withResponse).toBe(true);
    expect(fetchReply).toHaveBeenCalledTimes(mode === 'slash without a message resource' ? 1 : 0);
    const { description } = edit.mock.calls[0][0].embeds[0].toJSON();
    expect(description).toContain('40ms');
    expect(description).toContain('42ms');
});
