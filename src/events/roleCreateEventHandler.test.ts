import type { Role } from 'discord.js';
import GuildConfigModel from '#models/guildConfig.model';
import { GuildConfigCache } from '#util/guildConfigCache';
import { Modlog } from '#util/modlog';
import { RoleCreateEventHandler } from './roleCreateEventHandler';

jest.mock('#models/guildConfig.model', () => ({ findOne: jest.fn() }));
jest.mock('#util/modlog', () => ({ Modlog: { logMessage: jest.fn() } }));
jest.mock('#util/logger', () => ({ logger: { info: jest.fn() } }));

function prompt() {
    const source = { id: 'previous', name: 'Student' };
    const waiting = { ...source };
    const staff = { id: 'staff', name: 'Staff' };
    const config = {
        guildId: 'guild',
        enableVerification: true,
        enablePins: false,
        enableModlog: true,
        prefix: '$',
        verificationRules: {
            baseYear: 2023,
            rules: [{ roles: [source, staff], department: 'any', matchType: 'anything', yearMatch: 'all' }],
            unverified: { roles: [waiting] },
        },
        save: jest.fn(),
    };
    jest.spyOn(GuildConfigCache, 'fetchConfig').mockResolvedValue(config);
    (GuildConfigModel.findOne as jest.Mock).mockResolvedValue(config);
    const guild = { id: 'guild', roles: { fetch: jest.fn() } };
    const target = { id: 'new', name: 'Student', editable: true, guild };
    guild.roles.fetch.mockResolvedValue(target);
    const button = { customId: 'replaceVerificationRole', user: { id: 'admin' }, deferUpdate: jest.fn(), editReply: jest.fn() };
    const message = { awaitMessageComponent: jest.fn().mockResolvedValue(button), edit: jest.fn() };
    (Modlog.logMessage as jest.Mock).mockResolvedValue(message);
    const run = () => RoleCreateEventHandler.checkNewRoleRuleUpdate('roleCreate', target as unknown as Role);
    return { run, config, source, waiting, staff, target, message, button };
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
});

it('replaces all references to the confirmed role, including unverified rules', async () => {
    const { run, config, source, waiting, staff, target } = prompt();
    await run();
    expect(target.guild.roles.fetch).toHaveBeenCalledWith('new', { force: true });
    expect(config.save).toHaveBeenCalledTimes(1);
    expect([source.id, waiting.id, staff.id]).toEqual(['new', 'new', 'staff']);
});

it.each(['renamed', 'deleted', 'uneditable', 'replaced', 'disabled'])(
    'does not redirect a rule if the role is %s during confirmation',
    async (change) => {
        const { run, config, source, waiting, staff, target, message, button } = prompt();
        message.awaitMessageComponent.mockImplementationOnce(() => {
            if (change === 'renamed') target.name = 'Staff';
            if (change === 'deleted') target.guild.roles.fetch.mockResolvedValue(null);
            if (change === 'uneditable') target.editable = false;
            if (change === 'replaced') source.id = waiting.id = 'other';
            if (change === 'disabled') config.enableVerification = false;
            return Promise.resolve(button);
        });
        await run();
        expect(config.save).not.toHaveBeenCalled();
        expect(staff.id).toBe('staff');
        expect(button.editReply).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
    }
);

it('does not offer an ambiguous replacement', async () => {
    const { run, waiting } = prompt();
    waiting.id = 'other';
    await run();
    expect(Modlog.logMessage).not.toHaveBeenCalled();
});
