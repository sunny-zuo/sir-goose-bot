import { setImmediate } from 'node:timers/promises';
import {
    ChatInputCommandInteraction,
    Client,
    ComponentType,
    Events,
    Interaction,
    MessageContextMenuCommandInteraction,
    MessageFlags,
    ModalSubmitInteraction,
    PermissionsBitField,
} from 'discord.js';
import type Goose from '#src/Client';
import { ButtonRole } from '#commands/chat/utility/buttonrole';
import { EditRoleButtons } from '#commands/contextMenu/message/editRoleButtons';
import { CreateRoleButtons } from '../modal/createRoleButtons';
import { DEFAULT_MESSAGE } from './forms';
import type { preview } from './views';
import { BUTTON_ROLE_PERMISSIONS, loadPost, savePost } from './posts';

// discord.js imports node:timers directly. Let the expiry test control its clock.
jest.mock('node:timers', () => ({
    ...jest.requireActual('node:timers'),
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
}));
jest.mock('#util/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('./posts', () => ({ ...jest.requireActual('./posts'), loadPost: jest.fn(), savePost: jest.fn() }));

const bot = {} as Goose;
const client = new Client({ intents: [] });
const original = { message: 'Programs and years', rows: [['3', '1'], ['2']] };

function fields(ids: string[] = [], message = '', row = '0') {
    return {
        getField: () => ({ type: ComponentType.RoleSelect, values: ids }),
        getTextInputValue: () => message,
        getStringSelectValues: () => [row],
    };
}

function session() {
    const message = { id: 'preview', channelId: 'channel', guildId: 'server' };
    const roles = ['Math', 'CS', '2028', '2029', 'Co-op'].map((name, index) => ({ id: String(index + 1), name, editable: true }));
    const guild = { id: 'server', ownerId: 'admin', roles: { cache: new Map(roles.map((r) => [r.id, r])) } };
    const common = {
        client,
        guild,
        guildId: guild.id,
        channelId: message.channelId,
        user: { id: 'admin' },
        member: { id: 'admin', guild, permissions: new PermissionsBitField(BUTTON_ROLE_PERMISSIONS) },
        inCachedGuild: () => true,
    };
    const display = jest.fn().mockResolvedValue(message);
    const entry = {
        ...common,
        deferReply: jest.fn(),
        reply: jest.fn(),
        editReply: display,
        fields: fields(['2', '1', '3', '4']),
        targetId: '123',
        options: { getSubcommand: () => 'edit', getString: () => 'https://discord.com/channels/789/456/123' },
    };
    const view = () => JSON.stringify(display.mock.calls.at(-1)?.[0]);
    const presses = async (customId: string, overrides: Record<string, unknown> = {}) => {
        const modal = 'fields' in overrides;
        const select = 'values' in overrides;
        const choice = {
            ...common,
            id: String(++sequence),
            message,
            customId,
            isModalSubmit: () => modal,
            isFromMessage: () => true,
            isButton: () => !modal && !select,
            isStringSelectMenu: () => select,
            showModal: jest.fn(),
            update: display,
            deferUpdate: jest.fn(),
            editReply: display,
            reply: jest.fn(),
            ...overrides,
        };
        client.emit(Events.InteractionCreate, choice as unknown as Interaction);
        await setImmediate();
        return choice;
    };
    let sequence = 0;
    function control(action: string) {
        const current: ReturnType<typeof preview> = display.mock.calls.at(-1)![0];
        for (const component of current.components) {
            const row = component.toJSON();
            if (row.type !== ComponentType.ActionRow) continue;
            for (const item of row.components) {
                if ('custom_id' in item && item.custom_id.endsWith(`:${action}`)) return item;
            }
        }
        throw Error(`Missing control ${action}`);
    }
    async function press(action: string, overrides: Record<string, unknown> = {}) {
        const item = control(action);
        expect(item.disabled).not.toBe(true);
        return presses(item.custom_id, overrides);
    }
    return {
        entry,
        control,
        display,
        view,
        press,
        presses,
        start: () => new CreateRoleButtons(bot).execute(entry as unknown as ModalSubmitInteraction),
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(savePost).mockResolvedValue({ url: 'https://discord.com/post' });
    (loadPost as jest.Mock).mockResolvedValue({ draft: original, message: { id: '123', url: 'https://discord.com/original' } });
});
afterEach(() => {
    jest.useRealTimers();
    expect(client.listenerCount(Events.InteractionCreate)).toBe(0);
});
afterAll(() => client.destroy());

it('opens the registered creation form without any numbered role options', async () => {
    const command = new ButtonRole(bot);
    const interaction = { options: { getSubcommand: () => 'create' }, showModal: jest.fn() };
    await command.execute(interaction as unknown as ChatInputCommandInteraction);
    expect(interaction.showModal.mock.calls[0][0].toJSON().custom_id).toBe(new CreateRoleButtons(bot).customId);
    expect(command.options[0]).not.toHaveProperty('options');
    expect(savePost).not.toHaveBeenCalled();
});

it('previews the submitted order, splits a row, adds roles, edits text and posts only after confirmation', async () => {
    const { entry, start, press, view } = session();
    const result = start();
    await setImmediate();
    expect(entry.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(view()).toContain(DEFAULT_MESSAGE);
    expect(view()).toMatch(/CS.*Math.*2028.*2029/);
    await press('role:3');
    await press('split');
    await press('done');
    const form = await press('add');
    expect(form.showModal.mock.calls[0][0].toJSON().title).toBe('Add roles');
    await press('add', { fields: fields(['5'], '', '1') });
    await press('text');
    await press('text', { fields: fields([], 'Pick a role') });
    expect(savePost).not.toHaveBeenCalled();
    await press('publish');
    await result;
    expect(savePost).toHaveBeenCalledTimes(1);
    expect(savePost).toHaveBeenCalledWith(
        entry.member,
        'channel',
        {
            rows: [
                ['2', '1'],
                ['3', '4', '5'],
            ],
            message: 'Pick a role',
        },
        undefined
    );
    expect(view()).toContain('https://discord.com/post');
    expect(view()).not.toContain('roleDraft:');
});

it.each(['menu', 'slash'])('edits in place from the %s command and supports undo without undoing a selection', async (mode) => {
    const { entry, press, view } = session();
    const result =
        mode === 'menu'
            ? new EditRoleButtons(bot).execute(entry as unknown as MessageContextMenuCommandInteraction)
            : new ButtonRole(bot).execute(entry as unknown as ChatInputCommandInteraction);
    await setImmediate();
    expect(loadPost).toHaveBeenCalledWith(entry.member, '123');
    expect(view()).toContain('Save changes');
    await press('role:1');
    await press('left');
    await press('remove');
    await press('undo');
    await press('role:2');
    await press('move', { values: ['1'] });
    await press('done');
    await press('publish');
    await result;
    expect(savePost).toHaveBeenCalledWith(
        entry.member,
        'channel',
        { message: original.message, rows: [['1', '2', '3']] },
        { messageId: '123', original }
    );
    expect(original.rows).toEqual([['3', '1'], ['2']]);
});

it('only enables Save changes for a different post, including after undo and moves back into place', async () => {
    const { entry, control, press, view } = session();
    const result = new EditRoleButtons(bot).execute(entry as unknown as MessageContextMenuCommandInteraction);
    await setImmediate();
    expect(view()).toContain('https://discord.com/original');
    expect(control('publish').disabled).toBe(true);
    await press('text');
    await press('text', { fields: fields([], original.message) });
    expect(control('undo').disabled).toBe(true);
    await press('role:1');
    await press('left');
    await press('right');
    await press('done');
    expect(control('publish').disabled).toBe(true);
    await press('undo');
    expect(control('publish').disabled).toBe(false);
    await press('undo');
    expect(control('publish').disabled).toBe(true);
    await press('cancel');
    await result;
    expect(savePost).not.toHaveBeenCalled();
});

it('adds to the only available row without asking for a row selection', async () => {
    const { entry, start, press } = session();
    entry.fields = fields(['1', '2', '3', '4', '5']);
    entry.guild.roles.cache.set('6', { id: '6', name: 'Events', editable: true });
    const result = start();
    await setImmediate();
    const form = await press('add');
    expect(form.showModal.mock.calls[0][0].toJSON().title).toBe('Add roles to row 2');
    const noRow = jest.fn();
    await press('add', { fields: { ...fields(['6']), getStringSelectValues: noRow } });
    expect(noRow).not.toHaveBeenCalled();
    await press('publish');
    await result;
    expect(savePost).toHaveBeenCalledWith(
        entry.member,
        'channel',
        expect.objectContaining({ rows: [['1', '2', '3', '4', '5'], ['6']] }),
        undefined
    );
});

it('leaves the draft usable when a form is closed, rejected or stale and discards on cancel', async () => {
    const { start, press, presses, view } = session();
    const result = start();
    await setImmediate();
    const first = await press('add');
    await press('text');
    await press('text', { fields: fields([], 'New text') });
    const stale = await presses(first.customId, { fields: fields(['5']) });
    expect(stale.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    await press('add');
    await press('add', { fields: fields(['2']) });
    expect(view()).toContain('<@&2> already has a button in row 1');
    expect(view()).toContain('New text');
    expect(view()).not.toContain('Co-op');
    await press('cancel');
    await result;
    expect(view()).toContain('discarded');
    expect(savePost).not.toHaveBeenCalled();
});

it('scopes controls to the requester and message and rechecks server permissions before saving', async () => {
    const { start, press, display, view } = session();
    const result = start();
    await setImmediate();
    await press('publish', { user: { id: 'another' } });
    await press('publish', { message: { id: 'another' } });
    expect(display).toHaveBeenCalledTimes(1);
    await press('publish', { member: { permissions: new PermissionsBitField() } });
    await result;
    expect(savePost).not.toHaveBeenCalled();
    expect(view()).toContain('Manage Roles');
});

it('keeps the draft for a correctable save error and closes it if the post changed', async () => {
    const { start, press, view } = session();
    jest.mocked(savePost)
        .mockResolvedValueOnce({ error: 'Remove a deleted role.', retry: true })
        .mockResolvedValueOnce({ error: 'Someone changed this post.' });
    const result = start();
    await setImmediate();
    await press('publish');
    expect(view()).toContain('Remove a deleted role.');
    await press('role:3');
    await press('remove');
    await press('publish');
    await result;
    expect(view()).toContain('Someone changed this post.');
    expect(view()).not.toContain('roleDraft:');
});

it('previews unavailable roles and lets the admin remove them without starting over', async () => {
    const { entry, start, press, view } = session();
    entry.guild.roles.cache.get('2')!.editable = false;
    const result = start();
    await setImmediate();
    expect(view()).toContain('can’t assign');
    await press('role:2');
    await press('remove');
    expect(view()).not.toContain('can’t assign');
    await press('publish');
    await result;
    expect(savePost).toHaveBeenCalledWith(entry.member, 'channel', expect.objectContaining({ rows: [['1', '3', '4']] }), undefined);
});

it('leaves no active controls after expiry', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const { start, view } = session();
    const result = start();
    await setImmediate();
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    await result;
    expect(view()).toContain('expired');
    expect(savePost).not.toHaveBeenCalled();
});
