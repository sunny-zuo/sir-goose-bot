import { ChatInputCommandInteraction, GuildMember, MessageFlags, PermissionsBitField } from 'discord.js';
import type Client from '#src/Client';
import { GlobalOverride } from './chat/owner/globaloverride';
import { Reload } from './chat/owner/reload';
import { Verify } from './chat/verification/verify';
import { GuildConfigCache } from '#util/guildConfigCache';
import { AdminConfigCache } from '#util/adminConfigCache';

jest.mock('#util/logger', () => ({ logger: { error: jest.fn() } }));
afterEach(() => jest.restoreAllMocks());

const client = { isOwner: (user: { id: string }) => user.id === 'owner' } as unknown as Client;

function commandInteraction(id: string, context: 'dm' | 'guild' | 'missing') {
    const user = { id };
    const guild = context === 'dm' ? null : { members: { me: {} } };
    const channel = {
        guild,
        isDMBased: () => !guild,
        isThread: () => false,
        permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.Administrator),
    };
    const member = context === 'guild' ? Object.assign(Object.create(GuildMember.prototype), { user }) : null;
    return { user, guild, channel, member, reply: jest.fn() } as unknown as ChatInputCommandInteraction;
}

it.each([
    ['admin', 'guild', false],
    ['admin', 'dm', false],
    ['admin', 'missing', false],
    ['owner', 'dm', false],
    ['owner', 'missing', false],
    ['owner', 'guild', true],
] as const)('checks /globaloverride for %s in %s', async (id, context, allowed) => {
    const interaction = commandInteraction(id, context);
    expect(await new GlobalOverride(client).checkCommandPermissions(interaction)).toBe(allowed);
    if (!allowed) expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
});

it('still accepts /verify in DMs', async () => {
    expect(await new Verify(client).checkCommandPermissions(commandInteraction('student', 'dm'))).toBe(true);
});

it('tells the owner if a reload could not read the admin settings', async () => {
    jest.spyOn(GuildConfigCache, 'reloadCache').mockResolvedValue(undefined);
    jest.spyOn(AdminConfigCache, 'reloadCache').mockRejectedValue(new Error('offline'));
    const interaction = { deferReply: jest.fn(), editReply: jest.fn() };
    await new Reload(client).execute(interaction as unknown as ChatInputCommandInteraction);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('try again'));
});
