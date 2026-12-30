import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { Collection, Events } from 'discord.js';
import type Client from '#src/Client';
import ButtonRoleModel from '#models/buttonRole.model';
import { logger } from '#util/logger';
import { registerEvents } from './index';

jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));
jest.mock('#models/buttonRole.model', () => ({
    deleteOne: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 2 }),
}));

const client = Object.assign(new EventEmitter(), { user: { id: 'bot' } });
const partial = { id: 'uncached', partial: true };
const prompt = { id: 'prompt', partial: false, author: client.user, components: [{}] };
const plain = { ...prompt, id: 'plain', components: [] };
const other = { ...prompt, id: 'other', author: { id: 'someone-else' } };

beforeAll(() => registerEvents(client as unknown as Client));
beforeEach(() => jest.clearAllMocks());

it('checks uncached deletions and the bot’s component messages for role prompts', async () => {
    for (const message of [partial, prompt, plain, other]) client.emit(Events.MessageDelete, message);
    await setImmediate();

    expect(ButtonRoleModel.deleteOne).toHaveBeenCalledTimes(2);
    expect(ButtonRoleModel.deleteOne).toHaveBeenCalledWith({ messageId: 'uncached' });
    expect(ButtonRoleModel.deleteOne).toHaveBeenCalledWith({ messageId: 'prompt' });
    expect(logger.error).not.toHaveBeenCalled();
});

it('applies the same filter to bulk deletions and skips empty database writes', async () => {
    for (const batch of [
        [partial, prompt, plain, other],
        [plain, other],
    ]) {
        client.emit(Events.MessageBulkDelete, new Collection(batch.map((message) => [message.id, message])), {});
    }
    await setImmediate();

    expect(ButtonRoleModel.deleteMany).toHaveBeenCalledTimes(1);
    expect(ButtonRoleModel.deleteMany).toHaveBeenCalledWith({ messageId: { $in: ['uncached', 'prompt'] } });
    expect(logger.error).not.toHaveBeenCalled();
});
