import { ChatInputCommandInteraction, DiscordjsErrorCodes, User } from 'discord.js';
import * as service from '#services/roleAssignmentService';
import VerificationOverrideModel from '#models/verificationOverride.model';
import { handleCreateOverride } from './verifyOverrideCreate';

jest.mock('#models/verificationOverride.model', () => ({
    __esModule: true,
    default: { exists: jest.fn(), insertMany: jest.fn() },
    OverrideScope: { GUILD: 'GUILD', GLOBAL: 'GLOBAL' },
}));
jest.mock('#util/modlog', () => ({ Modlog: { logUserAction: jest.fn().mockResolvedValue(undefined) } }));

function member(id: string, username = 'Maya'): User {
    return { id, username, toString: () => `<@${id}>` } as User;
}

const student = member('100000000000000001');
const plan = {
    selection: { kind: 'matched', ruleIndex: 0 } as const,
    add: ['SE'],
    remove: ['CS'],
    desired: ['SE'],
};

function flow(...actions: string[]) {
    const message = { awaitMessageComponent: jest.fn() };
    const editReply = jest.fn().mockResolvedValue(message);
    const interaction = { deferred: true, user: { id: 'admin' }, editReply } as unknown as ChatInputCommandInteraction;
    const button = {
        user: interaction.user,
        guild: { id: 'server', roles: { cache: new Map<string, { name: string }>() } },
        memberPermissions: { has: jest.fn().mockReturnValue(true) },
        inCachedGuild: () => true,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        editReply,
        followUp: jest.fn(),
        update: jest.fn(),
        deferUpdate: jest.fn(),
    };
    for (const customId of actions) message.awaitMessageComponent.mockResolvedValueOnce({ ...button, customId });
    return { interaction, button, editReply, message };
}

beforeEach(() => {
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: plan });
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({ success: true, value: { ...plan, nicknameChanged: false } });
});
afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
});

it('uses the same plan for a partial override after navigating back and recomputes on save', async () => {
    const { interaction, button, editReply } = flow(
        'verifyoverrideContinue',
        'verifyoverrideConfirmBack',
        'verifyoverrideContinue',
        'verifyoverrideConfirmCreate'
    );
    await handleCreateOverride(interaction, [student], 'SE');
    expect(button.update).toHaveBeenCalledTimes(1);
    expect(service.previewGuildRoles).toHaveBeenCalledTimes(3);
    expect(service.previewGuildRoles).toHaveBeenCalledWith(button.guild, student.id, { kind: 'create', values: { department: 'SE' } });
    const description = editReply.mock.calls[1][0].embeds[0].data.description;
    expect(description).toContain('Add <@&SE>');
    expect(description).toContain('Remove <@&CS>');
    expect(description).not.toContain('moderator');
    expect(VerificationOverrideModel.insertMany).toHaveBeenCalledTimes(1);
    expect(service.assignGuildRoles).toHaveBeenCalledWith(button.guild, student.id, { kind: 'override' });
});

it('gives selection and confirmation one ten-minute window and clears an expired preview', async () => {
    const { interaction, message, editReply } = flow('verifyoverrideContinue');
    const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
    jest.spyOn(service, 'previewGuildRoles').mockImplementationOnce(() => {
        clock.mockReturnValue(6 * 60 * 1000);
        return Promise.resolve({ success: true, value: plan });
    });
    message.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });

    await handleCreateOverride(interaction, [student], 'SE');

    const waits = message.awaitMessageComponent.mock.calls.map(([options]) => options.time);
    expect(waits).toEqual([10 * 60 * 1000, 4 * 60 * 1000]);
    expect(editReply).toHaveBeenLastCalledWith({
        content: expect.stringContaining('expired'),
        embeds: [],
        components: [],
        attachments: [],
    });
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('shows only additions for a grant-only preview', async () => {
    const { interaction, editReply } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCancel');
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: { ...plan, remove: [] } });
    await handleCreateOverride(interaction, [student], 'SE');
    const description = editReply.mock.calls[1][0].embeds[0].data.description;
    expect(description).toContain('Add <@&SE>');
    expect(description).not.toContain('Remove');
});

it('shows every role for multiple members when the changes fit', async () => {
    const { interaction, editReply } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCancel');
    const other = member('100000000000000002', 'Noor');
    const remove = ['1', '2', '3', '4', '5'];
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: { ...plan, remove } });

    await handleCreateOverride(interaction, [student, other], 'SE');
    const preview = editReply.mock.calls[1][0];
    expect(preview.files).toBeUndefined();
    const description = preview.embeds[0].toJSON().description;
    expect(description.match(/<@&5>/g)).toHaveLength(2);
    expect(description).not.toContain('more');
});

it('attaches all changes when a private preview overflows and clears them on back and cancel', async () => {
    const { interaction, button, editReply } = flow(
        'verifyoverrideContinue',
        'verifyoverrideConfirmBack',
        'verifyoverrideContinue',
        'verifyoverrideConfirmCancel'
    );
    const remove = Array.from({ length: 200 }, (_, i) => `100000000000000${100 + i}`);
    for (const id of remove) button.guild.roles.cache.set(id, { name: 'Former role' });
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: { ...plan, remove } });

    await handleCreateOverride(interaction, [student], 'SE');
    const preview = editReply.mock.calls[1][0];
    expect(preview.embeds[0].toJSON().description).toContain('attached file');
    const details = preview.files[0].attachment.toString();
    expect(details).toContain(`Maya (${student.id})`);
    expect(details).toContain('Add Role (SE)');
    expect(details).toContain(`Remove Former role (${remove[0]})`);
    expect(details).toContain(`Former role (${remove[199]})`);
    expect(details.match(/Former role/g)).toHaveLength(200);
    expect(button.update).toHaveBeenNthCalledWith(1, expect.objectContaining({ attachments: [] }));
    expect(button.update).toHaveBeenNthCalledWith(2, expect.objectContaining({ attachments: [] }));
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it.each(['permissions', 'conflict'])('refuses to persist changes after a %s change', async (problem) => {
    const { interaction, button } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCreate');
    if (problem === 'permissions') button.memberPermissions.has.mockReturnValue(false);
    else (VerificationOverrideModel.exists as jest.Mock).mockResolvedValueOnce({ _id: 'other' });
    await handleCreateOverride(interaction, [student], 'SE', '2023');
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
    expect(service.assignGuildRoles).not.toHaveBeenCalled();
});

it('offers correction when a partial override is still incomplete', async () => {
    const { interaction, button } = flow('verifyoverrideContinue', 'verifyoverrideCancel');
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: { ...plan, selection: { kind: 'unverified' } } });
    await handleCreateOverride(interaction, [student], 'SE');
    expect(button.followUp.mock.calls[0][0].embeds[0].data.description).toContain('Select both');
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('fits a ten-member failure report with long role names in one Discord embed', async () => {
    const { interaction, editReply } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCreate');
    const users = Array.from({ length: 10 }, (_, i) => member(`1000000000000000000${i}`));
    const ids = Array.from({ length: 100 }, (_, i) => `10000000000000000${100 + i}`);
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({
        success: false,
        error: 'unmanageable-roles',
        missing: ids.map((id) => ({ id, name: 'x'.repeat(100) })),
        restricted: ids.map((id) => '2' + id.slice(1)),
    });
    await handleCreateOverride(interaction, users, 'a'.repeat(100), '2023');
    const result = editReply.mock.calls[2][0].embeds[0].toJSON();
    expect(result.description.length).toBeLessThanOrEqual(4096);
    expect(result.description).toContain('99 more');
    expect(result.description).toContain(users[9].toString());
});

it('does not report success when Discord rejects the sync after saving', async () => {
    const { interaction, editReply } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCreate');
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({ success: false, error: 'update-failed', action: 'add', roleId: 'SE' });
    await handleCreateOverride(interaction, [student], 'SE', '2023');
    expect(VerificationOverrideModel.insertMany).toHaveBeenCalledTimes(1);
    expect(editReply.mock.calls[2][0].embeds[0].data.description).toContain('add <@&SE>');
});

it.each(['missing inherited year', 'different removal'])('does not save a stale preview after a %s', async (reason) => {
    const { interaction, editReply } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCreate');
    const changed =
        reason === 'missing inherited year'
            ? { ...plan, selection: { kind: 'unverified' } as const, desired: [], remove: ['CS'], add: [] }
            : { ...plan, remove: ['CS', 'other'] };
    jest.spyOn(service, 'previewGuildRoles')
        .mockResolvedValueOnce({ success: true, value: plan })
        .mockResolvedValueOnce({ success: true, value: changed });
    await handleCreateOverride(interaction, [student], 'SE');
    expect(editReply.mock.calls[2][0].content).toContain('No overrides were created');
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
    expect(service.assignGuildRoles).not.toHaveBeenCalled();
});

it('warns if a profile becomes incomplete after the override is saved', async () => {
    const { interaction, editReply } = flow('verifyoverrideContinue', 'verifyoverrideConfirmCreate');
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({
        success: true,
        value: {
            selection: { kind: 'unverified' },
            nicknameChanged: false,
            desired: [],
            remove: ['CS'],
            add: [],
        },
    });
    await handleCreateOverride(interaction, [student], 'SE');
    expect(editReply.mock.calls[2][0].embeds[0].data.description).toContain('complete profile');
});

it('allows a 100 character department and explains why a longer option cannot be displayed', async () => {
    const valid = flow('verifyoverrideCancel');
    await handleCreateOverride(valid.interaction, [student], 'x'.repeat(100));
    expect(valid.button.update).toHaveBeenCalledTimes(1);
    const long = flow();
    await handleCreateOverride(long.interaction, [student], 'x'.repeat(101));
    expect(long.editReply).toHaveBeenCalledWith(expect.stringContaining('100 characters'));
    expect(service.previewGuildRoles).not.toHaveBeenCalled();
});
