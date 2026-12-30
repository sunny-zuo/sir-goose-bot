import { MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction, CommandInteractionOptionResolver, UserContextMenuCommandInteraction } from 'discord.js';
import type Client from '#src/Client';
import { CreateVerificationOverride } from '#commands/contextMenu/user/createVerificationOverride';
import { AdminConfigCache, FLAGS } from '#util/adminConfigCache';
import { GuildConfigCache } from '#util/guildConfigCache';
import { VerifyOverride } from './verifyoverride';
import * as creation from './verifyOverrideFlows/verifyOverrideCreate';

afterEach(() => jest.restoreAllMocks());

describe.each(['slash command', 'member menu'])('override access via the %s', (entry) => {
    it.each([
        { enabled: false, preview: false, allowed: '', error: 'Verification is not enabled' },
        { enabled: true, preview: true, allowed: '1234, 23', error: 'private preview' },
        { enabled: true, preview: true, allowed: '456, 123 ,', error: null },
        { enabled: true, preview: false, allowed: '', error: null },
    ])('checks eligibility privately with %j', async ({ enabled, preview, allowed, error }) => {
        const guild = { id: '123' };
        const targetUser = { id: 'student' };
        const interaction = { inCachedGuild: () => true, guild, targetUser, deferReply: jest.fn(), editReply: jest.fn() };
        jest.spyOn(GuildConfigCache, 'fetchConfig').mockResolvedValue({
            guildId: guild.id,
            enableVerification: enabled,
            enableModlog: false,
            enablePins: false,
            prefix: '$',
        });
        jest.spyOn(AdminConfigCache, 'getConfig').mockImplementation((key) =>
            Promise.resolve(key === FLAGS.VERIFY_OVERRIDE_PREVIEW ? String(preview) : allowed)
        );
        const create = jest.spyOn(creation, 'handleCreateOverride').mockResolvedValue(undefined);

        if (entry === 'slash command') {
            const command = new VerifyOverride({} as Client);
            expect(command.isTextCommand).toBe(false);
            const args = { getSubcommand: () => 'create', getUser: () => targetUser, getString: () => null, getNumber: () => null };
            await command.execute(
                interaction as unknown as ChatInputCommandInteraction,
                args as unknown as CommandInteractionOptionResolver
            );
        } else {
            await new CreateVerificationOverride({} as Client).execute(interaction as unknown as UserContextMenuCommandInteraction);
        }

        expect(interaction.deferReply).toHaveBeenCalledTimes(1);
        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        if (error) {
            expect(interaction.editReply.mock.calls[0][0].embeds[0].toJSON().description).toContain(error);
            expect(create).not.toHaveBeenCalled();
        } else {
            expect(create).toHaveBeenCalledTimes(1);
            expect(create.mock.calls[0][1]).toEqual([targetUser]);
        }
    });
});
