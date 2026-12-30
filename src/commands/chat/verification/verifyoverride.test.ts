import { ComponentType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import type { ChatInputCommandInteraction, CommandInteractionOptionResolver, UserContextMenuCommandInteraction } from 'discord.js';
import type Client from '#src/Client';
import { CreateVerificationOverride } from '#commands/contextMenu/user/createVerificationOverride';
import { AdminConfigCache, FLAGS } from '#util/adminConfigCache';
import { GuildConfigCache } from '#util/guildConfigCache';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { VerifyOverride } from './verifyoverride';

jest.mock('#util/logger', () => ({ logger: { error: jest.fn() } }));
const guild = { id: '123' };
const targetUser = { id: '100000000000000001' };
const admin = { permissions: new PermissionsBitField(VERIFICATION_ADMIN_PERMISSIONS) };

function request() {
    return {
        inCachedGuild: () => true,
        guild,
        targetUser,
        member: admin,
        memberPermissions: admin.permissions,
        showModal: jest.fn(),
        deferReply: jest.fn(),
        reply: jest.fn(),
        editReply: jest.fn(),
    };
}

async function slash(
    interaction: ReturnType<typeof request>,
    options: { department?: string; year?: number; blank?: boolean; subcommand?: string } = {}
) {
    const command = new VerifyOverride({} as Client);
    expect(command.isTextCommand).toBe(false);
    const args = {
        getSubcommand: () => options.subcommand ?? 'create',
        getUser: () => (options.blank ? null : targetUser),
        getString: () => options.department ?? null,
        getNumber: () => options.year ?? null,
    };
    await command.execute(interaction as unknown as ChatInputCommandInteraction, args as unknown as CommandInteractionOptionResolver);
}

beforeEach(() => {
    jest.spyOn(GuildConfigCache, 'fetchConfig').mockResolvedValue({
        guildId: guild.id,
        enableVerification: true,
        enableModlog: false,
        enablePins: false,
        prefix: '$',
    });
    jest.spyOn(AdminConfigCache, 'getConfig').mockResolvedValue('false');
});
afterEach(() => jest.restoreAllMocks());

describe.each(['slash command', 'member menu'])('override access via the %s', (entry) => {
    const run = (interaction: ReturnType<typeof request>) =>
        entry === 'slash command'
            ? slash(interaction)
            : new CreateVerificationOverride({} as Client).execute(interaction as unknown as UserContextMenuCommandInteraction);

    it.each([
        { enabled: false, preview: false, allowed: '', error: 'Verification is not enabled' },
        { enabled: true, preview: true, allowed: '1234, 23', error: 'private preview' },
        { enabled: true, preview: true, allowed: '456, 123 ,', error: null },
        { enabled: true, preview: false, allowed: '', error: null },
    ])('checks eligibility before opening a prefilled form with %j', async ({ enabled, preview, allowed, error }) => {
        const interaction = request();
        jest.mocked(GuildConfigCache.fetchConfig).mockResolvedValue({
            guildId: guild.id,
            enableVerification: enabled,
            enableModlog: false,
            enablePins: false,
            prefix: '$',
        });
        jest.mocked(AdminConfigCache.getConfig).mockImplementation((key) =>
            Promise.resolve(key === FLAGS.VERIFY_OVERRIDE_PREVIEW ? String(preview) : allowed)
        );
        await run(interaction);
        expect(interaction.deferReply).not.toHaveBeenCalled();
        if (error) {
            expect(interaction.reply).toHaveBeenCalledWith({ content: expect.stringContaining(error), flags: MessageFlags.Ephemeral });
            expect(interaction.showModal).not.toHaveBeenCalled();
            return;
        }
        expect(interaction.showModal).toHaveBeenCalledTimes(1);
        expect(interaction.showModal.mock.calls[0][0].toJSON()).toMatchObject({
            custom_id: 'verifyOverrideCreate',
            components: [
                { type: ComponentType.TextDisplay },
                {
                    type: ComponentType.Label,
                    component: {
                        type: ComponentType.UserSelect,
                        min_values: 1,
                        max_values: 10,
                        default_values: [{ id: targetUser.id, type: 'user' }],
                    },
                },
                {
                    type: ComponentType.Label,
                    component: { type: ComponentType.StringSelect, custom_id: 'department', required: false, min_values: 0 },
                },
                {
                    type: ComponentType.Label,
                    component: { type: ComponentType.StringSelect, custom_id: 'year', required: false, min_values: 0 },
                },
            ],
        });
    });

    it.each(['missing', 'channel only', 'no Manage Server'])('blocks insufficient server permissions (%s)', async (context) => {
        const interaction = request();
        const permission = context === 'channel only' ? PermissionFlagsBits.ManageGuild : PermissionFlagsBits.ManageRoles;
        Object.assign(interaction, { member: context === 'missing' ? null : { permissions: new PermissionsBitField(permission) } });
        await run(interaction);
        expect(interaction.showModal).not.toHaveBeenCalled();
        expect(interaction.reply).toHaveBeenCalledWith({ content: expect.stringContaining('Manage Roles'), flags: MessageFlags.Ephemeral });
        expect(GuildConfigCache.fetchConfig).not.toHaveBeenCalled();
    });
});

it.each(['view', 'list', 'delete'])('denies channel-only access to /verifyoverride %s privately', async (subcommand) => {
    const interaction = request();
    interaction.member = { permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild) };
    await slash(interaction, { subcommand });
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('Manage Roles'));
});

it('opens the picker without a member and preselects custom slash values', async () => {
    const interaction = request();
    const department = 'x'.repeat(100);
    await slash(interaction, { blank: true, department: ` ${department} `, year: 2005 });
    const [, members, departments, years] = interaction.showModal.mock.calls[0][0].toJSON().components;
    expect(members.component.default_values).toBeUndefined();
    expect(departments.component.options).toContainEqual(expect.objectContaining({ value: department, default: true }));
    expect(years.component.options).toContainEqual(expect.objectContaining({ value: '2005', default: true }));
});

it.each([{ department: 'x'.repeat(101) }, { year: 2024.5 }, { year: 1999 }])(
    'rejects invalid slash defaults %j privately',
    async (options) => {
        const interaction = request();
        await slash(interaction, options);
        expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
        expect(interaction.showModal).not.toHaveBeenCalled();
    }
);

it('fails closed if the rollout flag could not be loaded', async () => {
    jest.mocked(AdminConfigCache.getConfig).mockRejectedValueOnce(new Error('offline'));
    const interaction = request();
    await slash(interaction);
    expect(interaction.reply).toHaveBeenCalledWith({ content: expect.stringContaining('try again'), flags: MessageFlags.Ephemeral });
    expect(interaction.showModal).not.toHaveBeenCalled();
});
