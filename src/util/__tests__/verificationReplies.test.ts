import { Modlog } from '#util/modlog';
import { VERIFICATION_GUIDE_URL } from '#util/constants';
import { GuildMemberAddEventHandler } from '#src/events/guildMemberAddEventHandler';
import { ButtonInteractionCreateEventHandler } from '#src/events/buttonInteractionCreateEventHandler';
import { ButtonInteraction, ChatInputCommandInteraction, GuildMember, MessageFlags } from 'discord.js';
import type Client from '#src/Client';
import * as roles from '#services/roleAssignmentService';
import { sendVerificationReplies } from '#util/verification';
import UserModel from '#models/user.model';

jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('#models/user.model', () => ({ findOne: jest.fn(), updateOne: jest.fn() }));

const client = {} as Client;
function request(inGuild = true) {
    const editReply = jest.fn().mockResolvedValue(undefined);
    const send = jest.fn().mockResolvedValue(undefined);
    const interaction = {
        user: { id: 'student', send },
        guild: inGuild ? { id: 'guild' } : null,
        editReply,
    } as unknown as ChatInputCommandInteraction;
    return { interaction, send, editReply, response: () => editReply.mock.calls[editReply.mock.calls.length - 1][0].embeds[0].data };
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
});

it('shows all desired roles on a no-op sync without claiming Microsoft authentication', async () => {
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({
        success: true,
        value: { selection: { kind: 'matched', ruleIndex: 0 }, desired: ['SE'], add: [], remove: [], nicknameChanged: false },
    });
    const { interaction, response, send } = request();
    await sendVerificationReplies(client, interaction);
    expect(response().title).toBe('Roles up to date');
    expect(response().description).toContain('<@&SE>');
    expect(send).not.toHaveBeenCalled();
});

it('reports a genuine non-match separately from errors', async () => {
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({
        success: true,
        value: { selection: { kind: 'no-match' }, desired: [], add: [], remove: ['SE'], nicknameChanged: false },
    });
    const { interaction, response } = request();
    await sendVerificationReplies(client, interaction);
    expect(response().title).toBe('No matching roles');
});

it.each<[roles.SyncProblem, string]>([
    [{ success: false, error: 'banned', bannedUserId: 'other-account' }, 'active ban'],
    [{ success: false, error: 'lookup-failed' }, 'could not load'],
    [{ success: false, error: 'update-failed', roleId: 'SE', action: 'remove' }, 'remove <@&SE>'],
    [{ success: false, error: 'partial-update', roleId: 'CS', action: 'add' }, 'Some roles changed. I couldn’t add <@&CS>'],
    [{ success: false, error: 'invalid-rules', ruleIndex: 1, field: 'yearMatch' }, 'Rule #2 — invalid year condition'],
    [{ success: false, error: 'unmanageable-roles', missing: [], restricted: ['SE', 'CS'] }, 'manage <@&SE>, <@&CS>'],
    [{ success: false, error: 'unmanageable-roles', missing: [{ id: '42', name: 'SE' }], restricted: [] }, '`SE` (42)'],
])('reports an actionable problem without disclosing other accounts (%#)', async (failure, expected) => {
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue(failure);
    const { interaction, response } = request();
    await sendVerificationReplies(client, interaction);
    expect(response().title).toBe('Could not sync roles');
    expect(response().description).toContain(expected);
    expect(response().description).not.toContain('other-account');
    if (failure.error === 'update-failed' || failure.error === 'partial-update') {
        expect(response().description).toContain('Manage Roles');
        expect(response().description).toContain('move the Sir Goose role above');
    }
});

describe('a linked student running /verify in DMs', () => {
    const empty = { changed: 0, unchanged: 0, failed: 0, blocked: 0, skipped: 3, noMatch: 0, affectedServers: [] };
    beforeEach(() => {
        (UserModel.findOne as jest.Mock).mockReturnValue({
            lean: () => Promise.resolve({ verified: true, department: 'SE', uwid: 'student', o365CreatedDate: new Date('2023-06-01') }),
        });
    });

    it.each<[Awaited<ReturnType<typeof roles.assignAllRoles>>, string]>([
        [empty, 'not in any servers that use Sir Goose for verification'],
        [{ ...empty, changed: 2, unchanged: 1 }, 'up to date'],
        [{ ...empty, changed: 1, noMatch: 1 }, 'No roles matched'],
        [{ ...empty, changed: 2, failed: 1, affectedServers: ['MathSoc'] }, '`MathSoc`'],
        [{ ...empty, blocked: 1, affectedServers: ['CS Club'] }, '`CS Club`'],
        [{ ...empty, failed: 1 }, 'Try `/verify` again'],
    ])('edits the progress reply with a concise result (%#)', async (summary, expected) => {
        const sync = jest.spyOn(roles, 'assignAllRoles').mockResolvedValue(summary);
        const { interaction, editReply, response } = request(false);
        await sendVerificationReplies(client, interaction);
        expect(editReply).toHaveBeenCalledTimes(2);
        expect(editReply.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]);
        expect(editReply.mock.calls[0][0].embeds[0].data.description).toContain('Checking');
        expect(response().description).toContain(expected);
        expect(response().description).not.toMatch(/blocked|failed|servers updated|already current/i);
        if (summary === empty)
            expect(response().description).toContain(`\nSetting up your own server? [Read the setup guide](${VERIFICATION_GUIDE_URL})`);
        if (summary.affectedServers.length) expect(response().description).toContain('Run `/verify` there');
    });

    it('names confirmed servers and gives separate retry advice for an inconclusive lookup', async () => {
        jest.spyOn(roles, 'assignAllRoles').mockResolvedValue({
            ...empty,
            failed: 2,
            blocked: 1,
            affectedServers: ['MathSoc', 'CS Club'],
        });
        const { interaction, response } = request(false);
        await sendVerificationReplies(client, interaction);
        const { description } = response();
        expect(description).toContain('`MathSoc` and `CS Club`');
        expect(description).toContain('Try `/verify` again');
        expect(description).not.toMatch(/more|ban|blocked/i);
    });

    it('limits the server list, treats names as data and omits the reason for a block', async () => {
        const names = ['First `server`\n@everyone', 'MathSoc', 'CS Club', 'SE', 'Chess', 'Sixth', 'Seventh'];
        jest.spyOn(roles, 'assignAllRoles').mockResolvedValue({ ...empty, failed: 6, blocked: 1, affectedServers: names });
        const { interaction, response } = request(false);
        await sendVerificationReplies(client, interaction);
        const { description } = response();
        expect(description).toContain("`First 'server' @everyone`");
        expect(description).toContain('`Chess` and 2 more');
        expect(description).toContain('Run `/verify` in each server');
        expect(description).not.toMatch(/Sixth|Seventh|ban|blocked/i);
    });

    it('replaces the progress reply even when the server lookup fails', async () => {
        jest.spyOn(roles, 'assignAllRoles').mockRejectedValue(new Error('offline'));
        const { interaction, response } = request(false);
        await sendVerificationReplies(client, interaction);
        expect(response().title).toBe('Waterloo account linked');
        expect(response().description).toContain('Try `/verify` again');
    });
});

it.each([true, false])('handles a previously posted server verification button (DMs enabled = %s)', async (canSend) => {
    const env = process.env;
    process.env = { ...env, SERVER_URI: 'https://example.com' };
    try {
        const sync = jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({ success: false, error: 'incomplete-profile' });
        jest.spyOn(Modlog, 'logUserAction').mockResolvedValue(undefined);
        const { interaction, send, response } = request();
        if (!canSend) send.mockRejectedValueOnce(new Error('DMs disabled'));

        // This ID is embedded in messages that admins have already posted.
        const buttons = new ButtonInteractionCreateEventHandler(client).buttonInteractionHandlers;
        const deferReply = jest.fn();
        await buttons.get('requestVerificationLink')!.execute({ ...interaction, deferReply } as unknown as ButtonInteraction);
        expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(sync).toHaveBeenCalledWith(interaction.guild, interaction.user.id, { kind: 'verify' });
        expect(UserModel.updateOne).toHaveBeenCalledWith(
            { discordId: 'student' },
            expect.objectContaining({
                $set: { verifyRequestedAt: expect.any(Date), verifyRequestedServerId: 'guild', verifyLinkHash: expect.any(String) },
                $unset: { verifyStateHash: 1 },
            }),
            { upsert: true }
        );
        expect(send).toHaveBeenCalledTimes(1);
        const dm = send.mock.calls[0][0];
        expect(dm.embeds[0].toJSON().description).not.toMatch(/expir|hours?/i);
        expect(dm.components[0].toJSON().components[0].url).toMatch(/^https:\/\/example\.com\/verify\/[\w-]{43}$/);
        expect(response().title).toBe(canSend ? 'Verification link sent' : 'Unable to send verification link');
    } finally {
        process.env = env;
    }
});

it('uses readable role names in a welcome DM', async () => {
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({
        success: true,
        value: { selection: { kind: 'matched', ruleIndex: 0 }, desired: ['123'], add: ['123'], remove: [], nicknameChanged: false },
    });
    const send = jest.fn().mockResolvedValue(undefined);
    const guild = { id: 'guild', name: 'Waterloo', roles: { cache: new Map([['123', { name: 'Student' }]]) } };
    await new GuildMemberAddEventHandler(client).execute({ id: 'student', guild, send } as unknown as GuildMember);
    const description = send.mock.calls[0][0].embeds[0].toJSON().description;
    expect(description).toContain('Student');
    expect(description).not.toContain('<@&123>');
});
