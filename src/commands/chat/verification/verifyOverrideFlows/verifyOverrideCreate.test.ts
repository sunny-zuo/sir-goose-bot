import { ComponentType, DiscordjsErrorCodes, MessageFlags, ModalSubmitInteraction, PermissionsBitField, User } from 'discord.js';
import type Client from '#src/Client';
import * as service from '#services/roleAssignmentService';
import VerificationOverrideModel from '#models/verificationOverride.model';
import { AdminConfigCache } from '#util/adminConfigCache';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { GuildConfigCache } from '#util/guildConfigCache';
import { ModalSubmitInteractionCreateEventHandler } from '#src/events/modalSubmitInteractionCreateEventHandler';

jest.mock('#util/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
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

function flow(customId = 'verifyoverrideConfirmCreate') {
    const guild = { id: 'server', roles: { cache: new Map<string, { name: string }>() } };
    const user = { id: 'admin' };
    const admin = { permissions: new PermissionsBitField(VERIFICATION_ADMIN_PERMISSIONS) };
    const message = { awaitMessageComponent: jest.fn() };
    const editReply = jest.fn().mockResolvedValue(message);
    const shared = { user, guild, member: admin, memberPermissions: admin.permissions, inCachedGuild: () => true, editReply };
    const button = { ...shared, customId, showModal: jest.fn(), update: jest.fn(), deferUpdate: jest.fn() };
    message.awaitMessageComponent.mockResolvedValue(button);
    const interaction = {
        ...shared,
        customId: 'verifyOverrideCreate',
        isModalSubmit: () => true,
        deferReply: jest.fn(),
        deleteReply: jest.fn().mockResolvedValue(undefined),
        submit(users: User[], department?: string, year?: string, selected = users.map((u) => u.id)) {
            const fields = {
                getField: () => ({ type: ComponentType.UserSelect, values: selected, users: new Map(users.map((u) => [u.id, u])) }),
                getStringSelectValues: (name: string) => {
                    const value = name === 'year' ? year : department;
                    return value ? [value] : [];
                },
            };
            const handler = new ModalSubmitInteractionCreateEventHandler({} as Client);
            return handler.execute({ ...interaction, fields } as unknown as ModalSubmitInteraction);
        },
    };
    return { interaction, button, editReply, message };
}

beforeEach(() => {
    jest.spyOn(GuildConfigCache, 'fetchConfig').mockResolvedValue({
        guildId: 'server',
        enableVerification: true,
        enableModlog: false,
        enablePins: false,
        prefix: '$',
    });
    jest.spyOn(AdminConfigCache, 'getConfig').mockResolvedValue('false');
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: plan });
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({ success: true, value: { ...plan, nicknameChanged: false } });
});
afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
});

it.each([
    { department: 'SE', year: undefined, entranceYear: undefined },
    { department: undefined, year: '2023', entranceYear: 2023 },
])(
    'privately reviews a partial override, recomputes it and saves it in the current server %j',
    async ({ department, year, entranceYear }) => {
        const { interaction, button, editReply, message } = flow();
        await interaction.submit([student], department, year);
        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(service.previewGuildRoles).toHaveBeenCalledTimes(2);
        expect(service.previewGuildRoles).toHaveBeenCalledWith(button.guild, student.id, {
            kind: 'create',
            values: { department, entranceYear },
        });
        expect(message.awaitMessageComponent.mock.calls[0][0].filter({ user: { id: 'other' } })).toBe(false);
        const description = editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description).toContain('Add <@&SE>');
        expect(description).toContain('Remove <@&CS>');
        expect(VerificationOverrideModel.insertMany).toHaveBeenCalledWith([
            {
                discordId: student.id,
                guildId: 'server',
                scope: 'GUILD',
                createdBy: 'admin',
                department,
                o365CreatedDate: year ? new Date('2023-06-01') : undefined,
            },
        ]);
        expect(service.assignGuildRoles).toHaveBeenCalledWith(button.guild, student.id, { kind: 'override' });
    }
);

it('does not silently drop an unresolved user from a multi-member request', async () => {
    const { interaction, editReply } = flow();
    await interaction.submit([student], 'SE', '2023', [student.id, 'unresolved']);
    expect(editReply).toHaveBeenCalledWith(expect.stringContaining('all the selected members'));
    expect(service.previewGuildRoles).not.toHaveBeenCalled();
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('expires the private preview after ten minutes and clears any attachments', async () => {
    const { interaction, message, editReply } = flow();
    message.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
    await interaction.submit([student], 'SE');
    expect(message.awaitMessageComponent.mock.calls[0][0].time).toBe(10 * 60 * 1000);
    expect(editReply).toHaveBeenLastCalledWith({
        content: expect.stringContaining('expired'),
        embeds: [],
        components: [],
        attachments: [],
    });
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('shows only additions for a grant-only preview and cancels without a write', async () => {
    const { interaction, editReply, button } = flow('verifyoverrideCancel');
    jest.mocked(service.previewGuildRoles).mockResolvedValue({ success: true, value: { ...plan, remove: [] } });
    await interaction.submit([student], 'SE');
    const description = editReply.mock.calls[0][0].embeds[0].toJSON().description;
    expect(description).toContain('Add <@&SE>');
    expect(description).not.toContain('Remove');
    expect(button.update).toHaveBeenCalledWith(expect.objectContaining({ components: [], attachments: [] }));
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('previews all members and reopens the form with every member and custom value on edit', async () => {
    const { interaction, editReply, button } = flow('verifyoverrideEdit');
    const users = [student, member('100000000000000002', 'Noor')];
    const remove = ['1', '2', '3', '4', '5'];
    jest.mocked(service.previewGuildRoles).mockResolvedValue({ success: true, value: { ...plan, remove } });
    await interaction.submit(users, 'Data science', '2006');
    const preview = editReply.mock.calls[0][0];
    expect(preview.files).toBeUndefined();
    expect(preview.embeds[0].toJSON().description.match(/<@&5>/g)).toHaveLength(2);
    const [, members, departments, years] = button.showModal.mock.calls[0][0].toJSON().components;
    expect(members.component.default_values.map((u: { id: string }) => u.id)).toEqual(users.map((u) => u.id));
    expect(departments.component.options).toContainEqual(expect.objectContaining({ value: 'Data science', default: true }));
    expect(years.component.options).toContainEqual(expect.objectContaining({ value: '2006', default: true }));
    expect(interaction.deleteReply).toHaveBeenCalled();
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('attaches every change when a private preview overflows and clears it on cancel', async () => {
    const { interaction, button, editReply } = flow('verifyoverrideCancel');
    const remove = Array.from({ length: 200 }, (_, i) => `100000000000000${100 + i}`);
    for (const id of remove) button.guild.roles.cache.set(id, { name: 'Former role' });
    jest.spyOn(service, 'previewGuildRoles').mockResolvedValue({ success: true, value: { ...plan, remove } });

    await interaction.submit([student], 'SE');
    const preview = editReply.mock.calls[0][0];
    expect(preview.embeds[0].toJSON().description).toContain('attached file');
    const details = preview.files[0].attachment.toString();
    expect(details).toContain(`Maya (${student.id})`);
    expect(details).toContain('Add Role (SE)');
    expect(details).toContain(`Remove Former role (${remove[0]})`);
    expect(details).toContain(`Former role (${remove[199]})`);
    expect(details.match(/Former role/g)).toHaveLength(200);

    expect(button.update).toHaveBeenCalledWith(expect.objectContaining({ attachments: [] }));
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('checks server permissions again when submitting the modal', async () => {
    const { interaction, editReply } = flow();
    interaction.member = { permissions: new PermissionsBitField() };
    await interaction.submit([student], 'SE', '2023');
    expect(editReply).toHaveBeenCalledWith(expect.stringContaining('Manage Roles'));
    expect(service.previewGuildRoles).not.toHaveBeenCalled();
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it.each(['permissions', 'rollout', 'verification'])('rejects a confirmation after %s changed', async (problem) => {
    const { interaction, button } = flow();
    if (problem === 'permissions') button.member = { permissions: new PermissionsBitField() };
    if (problem === 'rollout') jest.mocked(AdminConfigCache.getConfig).mockResolvedValueOnce('false').mockResolvedValue('true');
    if (problem === 'verification') {
        const config = await GuildConfigCache.fetchConfig('server');
        jest.mocked(GuildConfigCache.fetchConfig)
            .mockResolvedValueOnce(config)
            .mockResolvedValue({ ...config, enableVerification: false });
    }
    await interaction.submit([student], 'SE', '2023');
    expect(button.update).toHaveBeenCalledWith(expect.objectContaining({ components: [], attachments: [], content: expect.any(String) }));
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
    expect(service.assignGuildRoles).not.toHaveBeenCalled();
});

it('rejects a conflicting confirmation without syncing any member', async () => {
    const { interaction, editReply } = flow();
    (VerificationOverrideModel.exists as jest.Mock).mockResolvedValueOnce({ _id: 'other' });
    await interaction.submit([student], 'SE', '2023');
    expect(editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining('already exists') }));
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
    expect(service.assignGuildRoles).not.toHaveBeenCalled();
});

it.each(['2023.5', '1999', 'NaN'])('rejects an invalid submitted entrance year %s', async (year) => {
    const { interaction, editReply } = flow();
    await interaction.submit([student], 'SE', year);
    expect(editReply).toHaveBeenCalledWith(expect.stringContaining('whole entrance year'));
    expect(service.previewGuildRoles).not.toHaveBeenCalled();
});

it('prevents saving a whole group when one member is ineligible', async () => {
    const { interaction, editReply } = flow('verifyoverrideCancel');
    const other = member('100000000000000002', 'Noor');
    jest.mocked(service.previewGuildRoles).mockResolvedValueOnce({ success: false, error: 'existing-override' });
    await interaction.submit([student, other], 'SE');
    const preview = editReply.mock.calls[0][0];
    expect(preview.embeds[0].toJSON().description).toContain('already has a server override');
    expect(preview.components[0].toJSON().components.map((b: { label: string }) => b.label)).toEqual(['Edit', 'Cancel']);
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it.each([undefined, 'SE'])('offers correction for incomplete selections (%s) without a create button', async (department) => {
    const { interaction, editReply, button } = flow('verifyoverrideEdit');
    jest.mocked(service.previewGuildRoles).mockResolvedValue({ success: true, value: { ...plan, selection: { kind: 'unverified' } } });
    await interaction.submit([student], department);
    const preview = editReply.mock.calls[0][0];
    expect(preview.embeds[0].toJSON().description).toContain(department ? 'Select both' : 'Choose a department');
    expect(preview.components[0].toJSON().components.map((b: { label: string }) => b.label)).toEqual(['Edit', 'Cancel']);
    expect(button.showModal).toHaveBeenCalled();
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
});

it('fits a ten-member failure report with long role names in one Discord embed', async () => {
    const { interaction, editReply } = flow();
    const users = Array.from({ length: 10 }, (_, i) => member(`1000000000000000000${i}`));
    const ids = Array.from({ length: 100 }, (_, i) => `10000000000000000${100 + i}`);
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({
        success: false,
        error: 'unmanageable-roles',
        missing: ids.map((id) => ({ id, name: 'x'.repeat(100) })),
        restricted: ids.map((id) => '2' + id.slice(1)),
    });
    await interaction.submit(users, 'a'.repeat(100), '2023');
    const result = editReply.mock.calls[1][0].embeds[0].toJSON();
    expect(result.description.length).toBeLessThanOrEqual(4096);
    expect(result.description).toContain('99 more');
    expect(result.description).toContain(users[9].toString());
});

it('does not report success when Discord rejects the sync after saving', async () => {
    const { interaction, editReply } = flow();
    jest.spyOn(service, 'assignGuildRoles').mockResolvedValue({ success: false, error: 'update-failed', action: 'add', roleId: 'SE' });
    await interaction.submit([student], 'SE', '2023');
    expect(VerificationOverrideModel.insertMany).toHaveBeenCalledTimes(1);
    expect(editReply.mock.calls[1][0].embeds[0].data.description).toContain('add <@&SE>');
});

it.each(['missing inherited year', 'different removal'])('does not save a stale preview after a %s', async (reason) => {
    const { interaction, editReply } = flow();
    const changed =
        reason === 'missing inherited year'
            ? { ...plan, selection: { kind: 'unverified' } as const, desired: [], remove: ['CS'], add: [] }
            : { ...plan, remove: ['CS', 'other'] };
    jest.spyOn(service, 'previewGuildRoles')
        .mockResolvedValueOnce({ success: true, value: plan })
        .mockResolvedValueOnce({ success: true, value: changed });
    await interaction.submit([student], 'SE');
    expect(editReply.mock.calls[1][0].content).toContain('No overrides were created');
    expect(VerificationOverrideModel.insertMany).not.toHaveBeenCalled();
    expect(service.assignGuildRoles).not.toHaveBeenCalled();
});

it('warns if a profile becomes incomplete after the override is saved', async () => {
    const { interaction, editReply } = flow();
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
    await interaction.submit([student], 'SE');
    expect(editReply.mock.calls[1][0].embeds[0].data.description).toContain('complete profile');
});
