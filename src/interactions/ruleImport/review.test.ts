import {
    ButtonInteraction,
    ChatInputCommandInteraction,
    Collection,
    DiscordjsErrorCodes,
    Guild,
    MessageFlags,
    ModalSubmitInteraction,
} from 'discord.js';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import GuildConfigModel from '#models/guildConfig.model';
import UserModel from '#models/user.model';
import { reviewRules, saveRules } from '#services/ruleImport';
import { GuildConfigCache } from '#util/guildConfigCache';
import { showVerificationRules, verificationRulesMessage } from './panel';
import { serializeVerificationRules } from '#util/verificationRules';
import { VerifyRulesButton } from '../button/verifyRulesButton';
import { VerifyRulesModalSubmitInteractionHandler } from '../modal/verifyRulesModalSubmitInteractionHandler';

jest.mock('#util/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

const guildId = 'review';
const verified = { id: '10', name: 'Verified' };
const engineering = { id: '20', name: 'Eng' };
const newcomer = { id: '30', name: 'New' };
const specific = { roles: [verified, engineering], department: 'ENG/', matchType: 'begins', yearMatch: 'equal', year: 2025 };
const everyone = { roles: [verified], department: 'any', matchType: 'anything', yearMatch: 'all' };
const original = { baseYear: -1, rules: [specific, everyone], unverified: { roles: [newcomer] }, forceRename: true };
const reordered = { ...original, rules: [everyone, specific] };
const client = {} as Client;

function review(text = serializeVerificationRules(reordered)) {
    const roles = new Collection([verified, engineering, newcomer].map((role) => [role.id, { ...role, editable: true }]));
    const add = jest.fn();
    const remove = jest.fn();
    const guild = {
        id: guildId,
        roles: { fetch: jest.fn().mockResolvedValue(roles), cache: roles },
        members: {
            fetch: jest.fn(({ user }) =>
                Promise.resolve({
                    id: user,
                    user: { bot: false },
                    roles: {
                        cache: new Map([
                            [verified.id, verified],
                            [engineering.id, engineering],
                        ]),
                        add,
                        remove,
                    },
                })
            ),
        },
    };
    const common = {
        guild,
        user: { id: '1' },
        inCachedGuild: () => true,
        member: { permissions: { has: () => true } },
    };
    const action = {
        ...common,
        customId: 'saveRules',
        isButton: () => true,
        isUserSelectMenu: () => false,
        update: jest.fn(),
        deferUpdate: jest.fn(),
        editReply: jest.fn().mockResolvedValue({
            awaitMessageComponent: jest.fn().mockRejectedValue({ code: DiscordjsErrorCodes.InteractionCollectorError }),
        }),
    };
    const message = { attachments: new Collection([['900', { id: '900' }]]), awaitMessageComponent: jest.fn().mockResolvedValue(action) };
    const interaction = {
        ...common,
        reply: jest.fn(),
        deferReply: jest.fn(),
        editReply: jest.fn().mockResolvedValue(message),
    };
    const fields = { fields: new Map([['ruleStringInput', {}]]), getTextInputValue: () => text, getUploadedFiles: jest.fn() };
    const submit = () =>
        new VerifyRulesModalSubmitInteractionHandler(client).execute({ ...interaction, fields } as unknown as ModalSubmitInteraction);
    const restore = () => new VerifyRulesButton(client).execute(interaction as unknown as ButtonInteraction, 'restore');
    const selection = {
        ...action,
        customId: 'ruleExample',
        isButton: () => false,
        isUserSelectMenu: () => true,
        values: ['2'],
        editReply: jest.fn(),
    };
    const cancel = { ...action, customId: 'cancelRules' };
    return { submit, restore, interaction, action, message, roles, add, remove, fields, selection, cancel };
}

let mongo: MongoMemoryServer;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await connect(mongo.getUri());
    await UserModel.create({
        discordId: '1',
        verified: true,
        uwid: 'private-id',
        department: 'ENG/Chemical',
        o365CreatedDate: new Date('2025-06-01'),
    });
}, 60000);
afterAll(async () => {
    await connection.close();
    await mongo.stop();
});
beforeEach(async () => {
    await GuildConfigModel.deleteMany({});
    await GuildConfigModel.create({ guildId, enableVerification: false, verificationRules: original });
});
afterEach(() => jest.restoreAllMocks());

it('privately explains the actual effect of a reorder and lets the requester test another member before cancelling', async () => {
    await GuildConfigModel.updateOne({ guildId }, { $set: { enableVerification: true } });
    const { submit, interaction, message, action, add, remove, selection, cancel } = review();
    message.awaitMessageComponent.mockResolvedValueOnce(selection).mockResolvedValueOnce(cancel);
    await submit();

    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const first = interaction.editReply.mock.calls[0][0];
    const text = first.embeds[0].toJSON().description;
    expect(text).toContain('matches every verified member');
    expect(text).toContain('was #2');
    expect(text).toContain('Simulated roles for <@1>');
    expect(text).toContain('Would remove');
    expect(text).toContain('<@&20>');
    expect(text).not.toMatch(/private-id|Chemical|No longer managed/);
    expect(first.components[0].toJSON().components[0].custom_id).toBe('ruleExample');
    expect(first.components[1].toJSON().components).toMatchObject([{ custom_id: 'saveRules' }, { custom_id: 'cancelRules' }]);
    const { filter } = message.awaitMessageComponent.mock.calls[0][0];
    expect(filter({ user: { id: 'other' } })).toBe(false);
    expect(filter(interaction)).toBe(true);
    const other = selection.editReply.mock.calls[0][0].embeds[0].toJSON().description;
    expect(other).toContain('Simulated roles for <@2>');
    expect(other).toContain('Would add');
    expect(other).toContain('<@&30>');
    expect(other).not.toContain('Would remove');
    expect(action.update).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(serializeVerificationRules((await GuildConfigCache.fetchConfig(guildId, true)).verificationRules)).toBe(
        serializeVerificationRules(original)
    );
});

it.each([false, true])(
    'keeps setup private, including a picker opened before verification was disabled (started enabled = %s)',
    async (enabled) => {
        if (enabled) await GuildConfigModel.updateOne({ guildId }, { $set: { enableVerification: true } });
        const { submit, interaction, message, selection, cancel } = review();
        message.awaitMessageComponent
            .mockImplementationOnce(async () => {
                if (enabled) await GuildConfigModel.updateOne({ guildId }, { $set: { enableVerification: false } });
                return selection;
            })
            .mockResolvedValueOnce(cancel);
        await submit();
        const preview = interaction.editReply.mock.calls[0][0];
        expect(preview.embeds[0].toJSON().description).toContain('Simulated roles for <@1>');
        expect(preview.components).toHaveLength(enabled ? 2 : 1);
        expect(preview.components.at(-1).toJSON().components[0].custom_id).toBe('saveRules');
        expect(interaction.guild.members.fetch).toHaveBeenCalledTimes(1);
        expect(interaction.guild.members.fetch).toHaveBeenCalledWith(expect.objectContaining({ user: '1' }));
        const blocked = selection.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(blocked).toContain(enabled ? 'settings changed' : 'disabled');
        expect(blocked).not.toContain('Would add');
    }
);

it('does not create any settings for a timed-out first preview', async () => {
    await GuildConfigModel.deleteMany({});
    const { submit, message, interaction } = review();
    message.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
    await submit();
    expect(interaction.editReply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('expired'), components: [] })
    );
    expect(await GuildConfigModel.countDocuments()).toBe(0);
});

it('keeps the selected member and page across navigation without another lookup or upload', async () => {
    await GuildConfigModel.updateOne({ guildId }, { $set: { enableVerification: true } });
    const rules = Array.from({ length: 18 }, (_, i) => ({ ...specific, year: 1980 + i }));
    const { submit, action, message, interaction, selection, cancel, add, remove } = review(
        serializeVerificationRules({ ...original, rules })
    );
    const turn = (customId: string) => ({ ...action, customId, update: jest.fn() });
    const next = turn('rulePageNext');
    const last = turn('rulePageLast');
    const previous = turn('rulePagePrevious');
    const first = turn('rulePageFirst');
    for (const choice of [next, selection, last, previous, first, cancel]) message.awaitMessageComponent.mockResolvedValueOnce(choice);
    await submit();

    const initial = interaction.editReply.mock.calls[0][0];
    expect(initial.files[0].attachment.toString()).toContain('#18');
    expect(initial.components[0].toJSON().components).toMatchObject([
        { label: 'Next', custom_id: 'rulePageNext', disabled: false },
        { label: 'Prev', custom_id: 'rulePagePrevious', disabled: true },
        { label: 'First', custom_id: 'rulePageFirst', disabled: true },
        { label: 'Last', custom_id: 'rulePageLast', disabled: false },
    ]);
    const edits = [next.update, selection.editReply, last.update, previous.update, first.update].map((edit) => edit.mock.calls[0][0]);
    const descriptions = edits.map((edit) => edit.embeds[0].toJSON().description);
    expect(descriptions).toEqual([
        expect.stringMatching(/Page 2 of 4.*Simulated roles for <@1>/s),
        expect.stringMatching(/Page 2 of 4.*Simulated roles for <@2>/s),
        expect.stringMatching(/Page 4 of 4.*#18.*Simulated roles for <@2>/s),
        expect.stringMatching(/Page 3 of 4.*Simulated roles for <@2>/s),
        expect.stringMatching(/Page 1 of 4.*Simulated roles for <@2>/s),
    ]);
    expect(edits[2].components[0].toJSON().components).toMatchObject([
        { disabled: true },
        { disabled: false },
        { disabled: false },
        { disabled: true },
    ]);
    for (const edit of edits) {
        expect(edit.allowedMentions).toEqual({ parse: [] });
        expect(edit.files).toBeUndefined();
        expect(edit.attachments).toEqual([{ id: '900' }]);
    }
    expect(interaction.guild.members.fetch).toHaveBeenCalledTimes(2);
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(action.update).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Cancelled') }));
});

it('pages saved rules privately and keeps the download and persistent controls when paging expires', async () => {
    const rules = [...Array.from({ length: 42 }, (_, i) => ({ ...specific, year: 1980 + i })), everyone];
    await GuildConfigModel.updateOne(
        { guildId },
        { $set: { verificationRules: { ...original, rules }, previousVerificationRules: original } }
    );
    const { interaction, action, message } = review();
    const last = { ...action, customId: 'rulePageLast' };
    message.awaitMessageComponent
        .mockResolvedValueOnce(last)
        .mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
    await showVerificationRules(interaction as unknown as ChatInputCommandInteraction);

    const { filter } = message.awaitMessageComponent.mock.calls[0][0];
    expect(filter(last)).toBe(true);
    expect(filter({ ...last, user: { id: 'other' } })).toBe(false);
    expect(filter({ ...last, customId: 'verifyRules' })).toBe(false);
    expect(filter({ ...last, customId: 'verifyRules|restore' })).toBe(false);
    const initial = interaction.editReply.mock.calls[0][0];
    expect(initial.components[0].toJSON().content).toContain('Page 1 of 9');
    expect(initial.files[0].name).toBe('verification-rules.json');
    const turned = action.update.mock.calls[0][0];
    expect(turned.components[0].toJSON().content).toMatch(/Page 9 of 9.*#43.*Any verified member.*Unverified roles/s);
    expect(turned.allowedMentions).toEqual({ parse: [] });
    expect(turned.components).toHaveLength(4);
    const expired = interaction.editReply.mock.calls[1][0];
    expect(expired.components).toHaveLength(3);
    for (const edit of [turned, expired]) {
        expect(edit.files).toBeUndefined();
        expect(edit.attachments).toEqual([{ id: '900' }]);
        expect(edit.components.at(-2).toJSON().file.url).toBe('attachment://verification-rules.json');
        expect(edit.components.at(-1).toJSON().components).toMatchObject([
            {},
            { custom_id: 'verifyRules' },
            { custom_id: 'verifyRules|restore' },
        ]);
    }
    expect(interaction.guild.roles.fetch).toHaveBeenCalledTimes(1);
});

it('still offers the full comparison and export when a single rule is too big to display', async () => {
    const department = 'ENG/'.repeat(400);
    const { submit, interaction } = review(serializeVerificationRules({ ...original, rules: [{ ...specific, department }] }));
    await submit();
    const first = interaction.editReply.mock.calls[0][0];
    expect(first.embeds[0].toJSON().description).toContain('**#1**  See the attached file.');
    expect(first.files[0].attachment.toString()).toContain(department);
    expect(first.components).toHaveLength(1);

    const panel = verificationRulesMessage(await GuildConfigCache.fetchConfig(guildId, true));
    expect(panel.pages).toHaveLength(1);
    expect(panel.pages[0].toJSON().content).toContain('**#1**  See the attached file.');
    expect(panel.files?.[0].attachment.toString()).toContain(department);
});

it('saves a large upload only after review, keeps the old version and never downloads twice', async () => {
    const rules = { ...original, rules: Array.from({ length: 45 }, (_, i) => ({ ...specific, year: 1980 + i })) };
    const json = serializeVerificationRules(rules);
    expect(json.length).toBeGreaterThan(4000);
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(json));
    const { submit, fields, action, message, interaction } = review('');
    fields.fields.set('ruleFile', {});
    fields.getUploadedFiles.mockReturnValue(
        new Collection([
            [
                '123',
                {
                    id: '123',
                    name: 'verification-rules.json',
                    url: 'https://cdn.discordapp.com/ephemeral-attachments/9/123/verification-rules.json',
                    size: Buffer.byteLength(json),
                },
            ],
        ])
    );
    message.awaitMessageComponent.mockImplementationOnce(async () => {
        const stored = await GuildConfigCache.fetchConfig(guildId, true);
        expect(serializeVerificationRules(stored.verificationRules)).toBe(serializeVerificationRules(original));
        return action;
    });
    await submit();
    const preview = interaction.editReply.mock.calls[0][0];
    expect(preview.embeds[0].toJSON().description.length).toBeLessThan(4096);
    expect(preview.files[0].attachment.toString()).toContain('#45');
    expect(preview.files[0].attachment.toString()).toContain('Eng');
    expect(fetch).toHaveBeenCalledTimes(1);
    const saved = await GuildConfigCache.fetchConfig(guildId);
    expect(saved.verificationRules?.forceRename).toBe(true);
    expect(serializeVerificationRules(saved.previousVerificationRules)).toBe(serializeVerificationRules(original));
    const panel = verificationRulesMessage(saved);
    expect(panel.files?.[0].attachment.toString()).toBe(json);
    expect(panel.footer.at(-1)?.toJSON()).toMatchObject({
        components: expect.arrayContaining([expect.objectContaining({ custom_id: 'verifyRules|restore' })]),
    });
});

it.each(['permission', 'guild', 'settings', 'replacement', 'uneditable'])('refuses a stale save after a change in %s', async (change) => {
    const { submit, message, action, roles, add, remove } = review();
    message.awaitMessageComponent.mockImplementationOnce(async () => {
        if (change === 'permission') return { ...action, member: { permissions: { has: () => false } } };
        if (change === 'guild') return { ...action, guild: { id: 'other' } };
        if (change === 'settings') await GuildConfigModel.updateOne({ guildId }, { $set: { enableVerification: true } });
        if (change === 'replacement') {
            roles.delete('20');
            roles.set('21', { ...engineering, id: '21', editable: true });
        }
        if (change === 'uneditable') roles.get('20')!.editable = false;
        return action;
    });
    await submit();
    const stored = await GuildConfigCache.fetchConfig(guildId, true);
    expect(serializeVerificationRules(stored.verificationRules)).toBe(serializeVerificationRules(original));
    expect(stored.previousVerificationRules).toBeUndefined();
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});

it('only saves one of two competing reviews and keeps the original as the previous version', async () => {
    const guild = review().interaction.guild as unknown as Guild;
    const a = await reviewRules(guild, { text: serializeVerificationRules(reordered) });
    const b = await reviewRules(guild, { text: serializeVerificationRules({ ...original, rules: [everyone] }) });
    if (!a.success || !b.success) throw new Error('Both drafts should be valid');

    const results = await Promise.all([saveRules(guild, a.value), saveRules(guild, b.value)]);
    const saved = await GuildConfigCache.fetchConfig(guildId, true);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(serializeVerificationRules(saved.verificationRules)).toBe(serializeVerificationRules(results.find(Boolean)?.verificationRules));
    expect(serializeVerificationRules(saved.previousVerificationRules)).toBe(serializeVerificationRules(original));
});

it('reports the failing rule and leaves storage alone when an import contains invalid data', async () => {
    const { submit, interaction, message } = review(
        '{"v":2,"rules":[{"roles":[{"name":"Verified"}],"department":"any","match":"anything","yearMatch":"all"}]}'
    );
    await submit();
    const response = interaction.editReply.mock.calls[0][0];
    expect(response.embeds[0].toJSON().description).toMatch(/Rule #1.*role/);
    expect(response.components[0].toJSON().components[0].custom_id).toBe('verifyRules');
    expect(message.awaitMessageComponent).not.toHaveBeenCalled();
    expect(serializeVerificationRules((await GuildConfigCache.fetchConfig(guildId, true)).verificationRules)).toBe(
        serializeVerificationRules(original)
    );
});

it('exports current role names by ID even when verification is off, without changing saved settings', async () => {
    const { interaction, roles } = review();
    roles.get('10')!.name = 'Student';
    roles.get('30')!.name = 'Pending';
    await showVerificationRules(interaction as unknown as ChatInputCommandInteraction);
    const copy = interaction.editReply.mock.calls[0][0].components[1].toJSON().items[0].components[0].content;
    expect(copy).toContain('"roles":["Student","Eng"]');
    expect(copy).toContain('"unverified":{"roles":["Pending"]}');
    const stored = await GuildConfigCache.fetchConfig(guildId, true);
    expect(serializeVerificationRules(stored.verificationRules)).toBe(serializeVerificationRules(original));
});

it('gives a private retry when Discord cannot provide current role names', async () => {
    const { interaction } = review();
    interaction.guild.roles.fetch.mockRejectedValueOnce(new Error('Unavailable'));
    await showVerificationRules(interaction as unknown as ChatInputCommandInteraction);
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('/verifyrules'));
});

it.each(['deleted', 'uneditable'])('keeps a usable backup when repairing a %s role', async (problem) => {
    const backup = { baseYear: -1, rules: [everyone] };
    await GuildConfigModel.updateOne({ guildId }, { $set: { previousVerificationRules: backup } });
    const repair = review(serializeVerificationRules({ baseYear: -1, rules: [], unverified: original.unverified }));
    if (problem === 'deleted') repair.roles.delete('20');
    else repair.roles.get('20')!.editable = false;
    await repair.submit();
    const saved = await GuildConfigCache.fetchConfig(guildId, true);
    expect(saved.verificationRules?.rules).toHaveLength(0);
    expect(serializeVerificationRules(saved.previousVerificationRules)).toBe(serializeVerificationRules(backup));
    await repair.restore();
    const restored = await GuildConfigCache.fetchConfig(guildId, true);
    expect(serializeVerificationRules(restored.verificationRules)).toBe(serializeVerificationRules(backup));
    expect(restored.verificationRules?.forceRename).toBe(true);
});

it('checks the restored role again at confirmation', async () => {
    await review().submit();
    const { roles, restore, message, action } = review();
    message.awaitMessageComponent.mockImplementationOnce(() => {
        roles.get('20')!.editable = false;
        return Promise.resolve(action);
    });
    await restore();
    expect(action.editReply.mock.calls[0][0].embeds[0].toJSON().title).toBe('No rules changed');
    const saved = await GuildConfigCache.fetchConfig(guildId, true);
    expect(serializeVerificationRules(saved.verificationRules)).toBe(serializeVerificationRules(reordered));
    expect(serializeVerificationRules(saved.previousVerificationRules)).toBe(serializeVerificationRules(original));
});

it('preserves the backup on a no-op and restores by ID after a rename, never by a recycled name', async () => {
    await review().submit();
    const identical = review();
    identical.message.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
    await identical.submit();
    const receipt = identical.interaction.editReply.mock.calls[0][0];
    expect(receipt.embeds[0].toJSON().title).toContain('already saved');
    expect(receipt.components[0].toJSON().components).toMatchObject([{ custom_id: 'enableVerification' }]);
    const expired = identical.interaction.editReply.mock.calls[1][0];
    expect(expired.components).toEqual([]);
    expect(expired.embeds[0].toJSON().description).toContain('/config');
    expect((await GuildConfigCache.fetchConfig(guildId, true)).enableVerification).toBe(false);

    const missing = review();
    missing.roles.delete('20');
    missing.roles.set('21', { ...engineering, id: '21', editable: true });
    await missing.restore();
    expect(missing.message.awaitMessageComponent).not.toHaveBeenCalled();
    expect(missing.interaction.editReply.mock.calls[0][0].embeds[0].toJSON().description).toContain('deleted');

    const restore = review();
    restore.roles.get('20')!.name = 'Renamed';
    restore.roles.set('21', { id: '21', name: 'Renamed', editable: true });
    await restore.restore();
    expect(restore.interaction.editReply.mock.calls[0][0].components.at(-1).toJSON().components[0].label).toBe('Restore rules');
    const saved = await GuildConfigCache.fetchConfig(guildId, true);
    expect(saved.verificationRules?.rules[0].roles[1]).toMatchObject({ name: 'Renamed', id: '20' });
    expect(saved.verificationRules?.forceRename).toBe(true);
    expect(saved.previousVerificationRules?.rules[0].matchType).toBe('anything');
});
