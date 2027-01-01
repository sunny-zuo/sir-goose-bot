import { VerifyButton } from '#commands/chat/verification/verifybutton';
import { Verify } from '#commands/chat/verification/verify';
import { ReVerify } from '#commands/chat/verification/reverify';
import { GuildConfigCache } from '#util/guildConfigCache';
import { logger } from '#util/logger';
import { Modlog } from '#util/modlog';
import { SUPPORT_SERVER_URL, VERIFICATION_GUIDE_URL } from '#util/constants';
import { GuildMemberAddEventHandler } from '#src/events/guildMemberAddEventHandler';
import { ButtonInteractionCreateEventHandler } from '#src/events/buttonInteractionCreateEventHandler';
import { ButtonInteraction, ChatInputCommandInteraction, GuildMember, MessageFlags } from 'discord.js';
import type Client from '#src/Client';
import * as roles from '#services/roleAssignmentService';
import { sendVerificationReplies } from '#util/verification';
import UserModel from '#models/user.model';

jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('#util/adminConfigCache', () => ({ AdminConfigCache: { getConfig: jest.fn().mockResolvedValue('primary') } }));
jest.mock('#util/guildConfigCache', () => ({
    GuildConfigCache: { fetchConfig: jest.fn().mockResolvedValue({ enableVerification: true }) },
}));
jest.mock('#models/user.model', () => ({ findOne: jest.fn(), updateOne: jest.fn() }));

const client = {} as Client;
function request(inGuild = true) {
    const editReply = jest.fn().mockResolvedValue(undefined);
    const send = jest.fn().mockResolvedValue(undefined);
    const deferReply = jest.fn().mockResolvedValue(undefined);
    const interaction = {
        deferReply,
        ephemeral: true,
        user: { id: 'student', send },
        guild: inGuild ? { id: 'guild' } : null,
        editReply,
    } as unknown as ChatInputCommandInteraction;
    return {
        interaction,
        send,
        editReply,
        deferReply,
        response: () => editReply.mock.calls[editReply.mock.calls.length - 1][0].embeds[0].data,
    };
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

it('confirms verification when the server only assigns unverified roles', async () => {
    jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({
        success: true,
        value: { selection: { kind: 'no-verified-rules' }, desired: [], add: [], remove: [], nicknameChanged: false },
    });
    const { interaction, response } = request();
    await sendVerificationReplies(client, interaction);
    expect(response().title).toContain('verified in this server');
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
    expect(response().title).toBe('Couldn’t update your roles');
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

describe('verification link delivery', () => {
    const originalEnv = process.env;
    const verify = new Verify(client);
    const reverify = new ReVerify(client);
    const buttons = new ButtonInteractionCreateEventHandler(client).buttonInteractionHandlers;
    const requestButton = (interaction: ChatInputCommandInteraction) =>
        buttons.get('requestVerificationLink')!.execute(interaction as unknown as ButtonInteraction);
    const cases = [
        { entry: 'existing server button', run: requestButton },
        { entry: '/verify', run: (interaction: ChatInputCommandInteraction) => verify.execute(interaction) },
        { entry: '/reverify', run: (interaction: ChatInputCommandInteraction) => reverify.execute(interaction) },
    ];

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            SERVER_URI: 'https://example.com',
            CLIENT_ID: 'test',
            CLIENT_SECRET: 'test-secret',
            TENANT_ID: 'test',
        };
        jest.spyOn(roles, 'assignGuildRoles').mockResolvedValue({ success: false, error: 'incomplete-profile' });
        jest.spyOn(Modlog, 'logUserAction').mockResolvedValue(undefined);
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    it.each(cases)('keeps the normal DM flow for $entry', async ({ entry, run }) => {
        const { interaction, deferReply, send, response, editReply } = request();
        await run(interaction);
        expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        if (entry === '/reverify') expect(roles.assignGuildRoles).not.toHaveBeenCalled();
        else expect(roles.assignGuildRoles).toHaveBeenCalledWith(interaction.guild, interaction.user.id, { kind: 'verify' });
        expect(UserModel.updateOne).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(1);
        const dm = send.mock.calls[0][0];
        expect(dm.embeds[0].toJSON().title).toBe(entry === '/reverify' ? 'Refresh your Waterloo profile' : 'Verify with Waterloo');
        expect(dm.embeds[0].toJSON().description).toContain('Keep this link private');
        expect(dm.embeds[0].toJSON().description).not.toMatch(/expir|hours?/i);
        expect(dm.components[0].toJSON().components[0].url).toMatch(/^https:\/\/example\.com\/verify\/[\w-]{43}$/);
        expect(response().title).toBe('Verification link sent');
        expect(editReply.mock.calls[0][0].components).toBeUndefined();
    });

    it.each(cases)('shows the same button privately if $entry cannot deliver a DM', async ({ run }) => {
        const { interaction, deferReply, send, editReply, response } = request();
        send.mockRejectedValueOnce(new Error('DMs disabled'));
        await run(interaction);
        expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(deferReply.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
        expect(UserModel.updateOne).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(1);
        const original = send.mock.calls[0][0];
        expect(editReply).toHaveBeenCalledWith(original);
        expect(response().title).toBe(original.embeds[0].toJSON().title);
        expect(JSON.stringify(jest.mocked(Modlog.logUserAction).mock.calls)).not.toContain('/verify/');
    });

    it.each([
        { command: '/verify', run: verify, closedDMs: false },
        { command: '/reverify', run: reverify, closedDMs: true },
    ])('shows private sign-in help from $command without restarting verification', async ({ command, run, closedDMs }) => {
        const { interaction, send, editReply } = request();
        if (closedDMs) send.mockRejectedValueOnce(new Error('DMs disabled'));
        await run.execute(interaction);
        const message = (closedDMs ? editReply : send).mock.calls[0][0];
        const row = message.components[0].toJSON();
        const [id, topic] = row.components.find((button: { label: string }) => button.label === 'Trouble signing in?').custom_id.split('|');
        jest.clearAllMocks();

        const reply = jest.fn();
        await buttons.get(id)!.execute({ reply } as unknown as ButtonInteraction, topic);

        const result = reply.mock.calls[0][0];
        expect(result.flags).toBe(MessageFlags.Ephemeral);
        const { description } = result.embeds[0].toJSON();
        expect(description).toContain(command);
        expect(description).toContain('AADSTS50107');
        expect(description).toContain(SUPPORT_SERVER_URL);
        expect(JSON.stringify(result)).not.toContain(row.components[0].url);
        expect(UserModel.updateOne).not.toHaveBeenCalled();
        expect(roles.assignGuildRoles).not.toHaveBeenCalled();
    });

    it('posts a public Verify button without a personal link and gives private help on the existing ID', async () => {
        const { interaction, deferReply } = request();
        const post = jest.fn();
        const args = { getBoolean: () => true, getString: () => null } as unknown as Parameters<VerifyButton['execute']>[1];
        await new VerifyButton(client).execute(Object.assign(interaction, { channel: { isSendable: () => true, send: post } }), args);
        expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        const panel = post.mock.calls[0][0];
        expect(panel.components[0].toJSON().components).toMatchObject([
            { custom_id: 'requestVerificationLink' },
            { custom_id: 'verificationLearnMore' },
        ]);
        expect(JSON.stringify(panel)).not.toContain('/verify/');
        const reply = jest.fn();
        await buttons.get('verificationLearnMore')!.execute({ reply } as unknown as ButtonInteraction);
        const faq = reply.mock.calls[0][0];
        expect(faq.flags).toBe(MessageFlags.Ephemeral);
        expect(faq.embeds[0].toJSON()).toBeDefined();
    });

    it('retries a partial role update privately and only starts another sign-in when requested', async () => {
        jest.mocked(roles.assignGuildRoles)
            .mockResolvedValueOnce({ success: false, error: 'partial-update', roleId: '123', action: 'add' })
            .mockResolvedValueOnce({
                success: true,
                value: { selection: { kind: 'matched', ruleIndex: 0 }, desired: ['123'], add: ['123'], remove: [], nicknameChanged: false },
            });
        const first = request();
        await verify.execute(first.interaction);
        const actions = first.editReply.mock.calls[0][0].components[0].toJSON().components;
        expect(actions).toMatchObject([{ custom_id: 'requestVerificationLink', label: 'Check roles' }]);
        const next = request();
        await buttons.get(actions[0].custom_id)!.execute(next.interaction as unknown as ButtonInteraction);
        expect(next.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(next.response().description).toContain('<@&123>');
        expect(UserModel.updateOne).not.toHaveBeenCalled();
        const signIn = next.editReply.mock.calls[0][0].components[0].toJSON().components[1];
        expect(signIn.label).toBe('Sign in with Waterloo');
        const [id, action] = signIn.custom_id.split('|');
        const repeated = request();
        await buttons.get(id)!.execute(repeated.interaction as unknown as ButtonInteraction, action);
        expect(repeated.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(repeated.send.mock.calls[0][0].embeds[0].toJSON().title).toBe('Refresh your Waterloo profile');
        expect(roles.assignGuildRoles).toHaveBeenCalledTimes(2);
        expect(UserModel.updateOne).toHaveBeenCalledTimes(1);
    });

    it('never issues or posts a personal URL without a private reply', async () => {
        const { interaction, send, editReply, response } = request();
        await reverify.execute(Object.assign(interaction, { ephemeral: false }));
        expect(UserModel.updateOne).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(JSON.stringify(editReply.mock.calls)).not.toContain('/verify/');
        expect(response().description).toContain('/reverify');
    });

    it('replies in place when verification starts in a DM', async () => {
        const { interaction, editReply, send } = request(false);
        (UserModel.findOne as jest.Mock).mockReturnValue({ lean: () => Promise.resolve(null) });
        await verify.execute(interaction);
        expect(send).not.toHaveBeenCalled();
        expect(editReply.mock.calls[0][0].components[0].toJSON().components[0].url).toContain('https://example.com/verify/');
        expect(Modlog.logUserAction).not.toHaveBeenCalled();
    });

    it('shares one delayed DM between overlapping requests and allows a fresh request afterwards', async () => {
        const first = request();
        const second = request();
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        first.send.mockImplementationOnce(() => {
            started.resolve();
            return finish.promise;
        });

        const button = requestButton(first.interaction);
        await started.promise;
        const slash = reverify.execute(second.interaction);
        await new Promise((resolve) => setImmediate(resolve));
        finish.resolve();
        await Promise.all([button, slash]);

        expect(UserModel.updateOne).toHaveBeenCalledTimes(1);
        expect(first.send).toHaveBeenCalledTimes(1);
        expect(second.send).not.toHaveBeenCalled();
        expect(first.response().title).toBe('Verification link sent');
        expect(second.response().title).toBe('Verification link sent');
        await reverify.execute(second.interaction);
        expect(UserModel.updateOne).toHaveBeenCalledTimes(2);
        expect(second.send).toHaveBeenCalledTimes(1);
        expect(second.send.mock.calls[0][0].components[0].toJSON()).not.toEqual(first.send.mock.calls[0][0].components[0].toJSON());
    });

    it.each([true, false])('shares the link until the last private reply finishes (in guild = %s)', async (inGuild) => {
        const first = request(inGuild);
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        first.send.mockRejectedValue(new Error('DMs disabled'));
        first.editReply.mockImplementationOnce(() => {
            started.resolve();
            return release.promise;
        });
        const slow = reverify.execute(first.interaction);
        await started.promise;

        async function anotherRequest() {
            const next = request(inGuild);
            next.send.mockRejectedValue(new Error('DMs disabled'));
            await reverify.execute(next.interaction);
            return next.editReply.mock.calls[0][0].components[0].toJSON();
        }

        const original = first.editReply.mock.calls[0][0].components[0].toJSON();
        try {
            expect(await anotherRequest()).toEqual(original);
            expect(await anotherRequest()).toEqual(original);
            expect(UserModel.updateOne).toHaveBeenCalledTimes(1);
        } finally {
            release.resolve();
            await slow;
        }
        expect(await anotherRequest()).not.toEqual(original);
        expect(UserModel.updateOne).toHaveBeenCalledTimes(2);
    });

    it('keeps incomplete sign-in settings from replacing a link, without blocking role sync', async () => {
        delete process.env.CLIENT_SECRET;
        const signIn = request();
        await reverify.execute(signIn.interaction);
        expect(signIn.response().description).toContain('/reverify');
        expect(signIn.send).not.toHaveBeenCalled();
        expect(UserModel.updateOne).not.toHaveBeenCalled();

        jest.mocked(roles.assignGuildRoles).mockResolvedValueOnce({
            success: true,
            value: { selection: { kind: 'matched', ruleIndex: 0 }, desired: ['SE'], add: [], remove: [], nicknameChanged: false },
        });
        const linked = request();
        await verify.execute(linked.interaction);
        expect(linked.response().title).toBe('Roles up to date');
        expect(linked.send).not.toHaveBeenCalled();
    });

    it('gives different people separate buttons even when requests overlap', async () => {
        const a = request();
        const b = request();
        Object.assign(b.interaction.user, { id: 'different-student' });
        await Promise.all([verify.execute(a.interaction), verify.execute(b.interaction)]);
        expect(UserModel.updateOne).toHaveBeenCalledTimes(2);
        expect(a.send.mock.calls[0][0].components[0].toJSON()).not.toEqual(b.send.mock.calls[0][0].components[0].toJSON());
    });

    it('recovers from a failed issue without leaking details or leaving a pending delivery', async () => {
        const { interaction, send, response } = request();
        (UserModel.updateOne as jest.Mock).mockRejectedValueOnce(new Error('sensitive database error'));
        await verify.execute(interaction);
        expect(response().description).toContain('/verify');
        expect(send).not.toHaveBeenCalled();
        expect(JSON.stringify(jest.mocked(logger.error).mock.calls)).not.toContain('sensitive database error');
        await verify.execute(interaction);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('answers privately when guild settings cannot be loaded', async () => {
        const { interaction, send, response } = request();
        jest.mocked(GuildConfigCache.fetchConfig).mockRejectedValueOnce(new Error('unavailable'));
        await reverify.execute(interaction);
        expect(response().description).toContain('/reverify');
        expect(send).not.toHaveBeenCalled();
    });

    it('keeps disabled servers disabled', async () => {
        const { interaction, send, response } = request();
        (GuildConfigCache.fetchConfig as jest.Mock).mockResolvedValueOnce({ enableVerification: false });
        await requestButton(interaction);
        expect(response().description).toContain('does not have verification enabled');
        expect(send).not.toHaveBeenCalled();
        expect(UserModel.updateOne).not.toHaveBeenCalled();
    });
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
