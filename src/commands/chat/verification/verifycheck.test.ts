import {
    ButtonStyle,
    ChatInputCommandInteraction,
    CommandInteractionOptionResolver,
    DiscordjsErrorCodes,
    MessageFlags,
    PermissionFlagsBits,
    PermissionsBitField,
    RESTJSONErrorCodes,
    UserContextMenuCommandInteraction,
} from 'discord.js';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import { CheckVerification } from '#commands/contextMenu/user/checkVerification';
import BanModel from '#models/ban.model';
import GuildConfigModel from '#models/guildConfig.model';
import UserModel from '#models/user.model';
import VerificationOverrideModel, { OverrideScope } from '#models/verificationOverride.model';
import { VERIFICATION_ADMIN_PERMISSIONS } from '#util/constants';
import { VerifyCheck } from './verifycheck';

jest.mock('#util/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));

const guildId = '100000000000000000';
const discordId = '100000000000000001';
const profile = {
    discordId,
    verified: true,
    uwid: 'private01',
    givenName: 'PrivateFirst',
    surname: 'PrivateLast',
    department: 'PrivateProgram',
    o365CreatedDate: new Date('2023-06-01'),
};
const serverOverride = {
    guildId,
    discordId,
    scope: OverrideScope.GUILD,
    createdBy: 'privateCreator',
    department: profile.department,
    o365CreatedDate: profile.o365CreatedDate,
};
const role = (id: string) => ({ id, name: id, editable: true });
const verificationRules = {
    baseYear: 2023,
    renameType: 'FULL_NAME' as const,
    rules: [
        { department: 'Other', matchType: 'exact', yearMatch: 'all', roles: [role('old')] },
        { department: profile.department, matchType: 'exact', yearMatch: 'equal', roles: [role('verified')] },
        { matchType: 'anything', yearMatch: 'all', roles: [role('fallback')] },
    ],
    unverified: { roles: [role('unverified')] },
};

function request(action = 'verifycheckCancel', current: string[] = []) {
    const user = { id: 'admin' };
    const targetUser = {
        id: discordId,
        bot: false,
        username: 'PrivateUsername',
        displayName: 'Test Member',
        displayAvatarURL: () => 'https://example.com/test.png',
        toString: () => `<@${discordId}>`,
    };
    const permissions = new PermissionsBitField(VERIFICATION_ADMIN_PERMISSIONS);
    const cache = new Map(current.map((id) => [id, role(id)]));
    const roles = {
        cache,
        add: jest.fn((id: string) => Promise.resolve(cache.set(id, role(id)))),
        remove: jest.fn((id: string) => Promise.resolve(cache.delete(id))),
    };
    const target = { id: discordId, user: targetUser, roles, manageable: true, setNickname: jest.fn() };
    const available = new Map(['old', 'verified', 'fallback', 'unverified'].map((id) => [id, role(id)]));
    const guild = {
        id: guildId,
        roles: { cache: available, fetch: jest.fn().mockResolvedValue(available) },
        members: {
            fetch: jest.fn().mockResolvedValue(target),
            me: { permissions: new PermissionsBitField([PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageNicknames]) },
        },
        channels: { fetch: jest.fn() },
    };
    Object.assign(target, { guild });
    const choice = {
        customId: action,
        guild,
        user,
        inCachedGuild: () => true,
        member: { permissions },
        update: jest.fn(),
        deferReply: jest.fn(),
        editReply: jest.fn(),
        showModal: jest.fn(),
    };
    const prompt = { awaitMessageComponent: jest.fn().mockResolvedValue(choice) };
    const interaction = {
        guild,
        user,
        targetUser,
        inCachedGuild: () => true,
        member: { permissions },
        memberPermissions: permissions,
        deferReply: jest.fn(),
        editReply: jest.fn().mockResolvedValue(prompt),
    };
    const run = async (entry: 'member' | 'server' | 'menu' = 'member') => {
        if (entry === 'menu') {
            await new CheckVerification({} as Client).execute(interaction as unknown as UserContextMenuCommandInteraction);
        } else {
            const args = { getUser: (name: string) => (entry === 'member' && name === 'member' ? targetUser : null) };
            await new VerifyCheck({} as Client).execute(
                interaction as unknown as ChatInputCommandInteraction,
                args as unknown as CommandInteractionOptionResolver
            );
        }
        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        return interaction.editReply.mock.calls[0][0];
    };
    return { run, guild, interaction, choice, prompt, target, roles };
}

let mongo: MongoMemoryServer;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await connect(mongo.getUri());
}, 60000);
afterAll(async () => {
    await connection.close();
    await mongo.stop();
});
beforeEach(async () => {
    await Promise.all([
        GuildConfigModel.deleteMany({}),
        UserModel.deleteMany({}),
        BanModel.deleteMany({}),
        VerificationOverrideModel.deleteMany({}),
    ]);
    await GuildConfigModel.create({ guildId, enableVerification: true, verificationRules });
});
afterEach(() => jest.restoreAllMocks());

describe('private member checks', () => {
    it('shows the first matching rule and exact changes without exposing the profile or writing on cancel', async () => {
        await UserModel.create(profile);
        const { run, prompt, choice, roles } = request('verifycheckCancel', ['old', 'manual']);
        const report = await run();
        const { description } = report.embeds[0].toJSON();
        expect(description).toContain(`<@${discordId}>`);
        expect(description).toContain('Matched rule #2');
        expect(description).toContain('Add <@&verified>');
        expect(description).toContain('Remove <@&old>');
        expect(JSON.stringify(report)).not.toMatch(/private|2023|fallback|manual>/i);
        expect(report.components[0].toJSON().components).toMatchObject([
            { label: 'Sync roles', style: ButtonStyle.Danger },
            { label: 'Create override' },
            { label: 'Cancel' },
        ]);
        const { filter } = prompt.awaitMessageComponent.mock.calls[0][0];
        expect(filter({ user: { id: 'other' } })).toBe(false);
        expect(filter(choice)).toBe(true);
        expect(choice.update).toHaveBeenCalledWith({ components: [] });
        expect(roles.add).not.toHaveBeenCalled();
        expect(roles.remove).not.toHaveBeenCalled();
    });

    it('syncs just the reviewed roles from the member menu, leaving nicknames and unrelated roles alone', async () => {
        await UserModel.create(profile);
        const { run, guild, choice, roles, target } = request('verifycheckSync', ['old', 'manual']);
        await run('menu');
        expect(guild.members.fetch).toHaveBeenCalledTimes(2);
        expect(choice.update).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
        expect(roles.add).toHaveBeenCalledWith('verified', expect.stringContaining('admin'));
        expect([...roles.cache.keys()]).toEqual(['manual', 'verified']);
        expect(target.setNickname).not.toHaveBeenCalled();
        expect(choice.editReply.mock.calls[0][0].embeds[0].toJSON().title).toBe('Roles synced');
    });

    it('adds unverified roles while preserving manual verification grants', async () => {
        const { run, roles } = request('verifycheckSync', ['verified']);
        const report = await run();
        expect(report.embeds[0].toJSON().description).toContain('Unverified');
        expect(roles.remove).not.toHaveBeenCalled();
        expect([...roles.cache.keys()]).toEqual(['verified', 'unverified']);
    });

    it.each([true, false])('distinguishes a real mismatch from a server with no verified rules (has rules: %s)', async (hasRules) => {
        await UserModel.create(profile);
        const rules = hasRules ? [verificationRules.rules[0]] : [];
        await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.rules': rules } });
        const { run } = request(undefined, ['unverified']);
        const { description } = (await run()).embeds[0].toJSON();
        expect(description).toContain('Verified for this server');
        expect(description.includes('No verification rule matches')).toBe(hasRules);
        expect(description).toContain('Remove <@&unverified>');
    });

    it('attaches the full change list without profile or account details when it overflows the embed', async () => {
        await UserModel.create(profile);
        const many = Array.from({ length: 190 }, (_, index) => role(String(200000000000000000n + BigInt(index))));
        await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.rules.0.roles': many } });
        const { run, guild, roles } = request(
            'verifycheckCancel',
            many.map(({ id }) => id)
        );
        for (const item of many) guild.roles.cache.set(item.id, item);
        const report = await run();
        expect(report.embeds[0].toJSON().description.length).toBeLessThanOrEqual(4096);
        const changes = report.files[0].attachment.toString();
        expect(changes).not.toMatch(/private|2023/i);
        expect(changes).toContain('Add verified');
        for (const { id } of many) expect(changes).toContain(id);
        expect(roles.remove).not.toHaveBeenCalled();
    });

    it('offers a prefilled server override even when there are no role changes', async () => {
        const { run, choice, roles } = request('verifycheckOverride', ['unverified']);
        const report = await run();
        expect(report.components[0].toJSON().components).toMatchObject([{ label: 'Create override' }]);
        const modal = choice.showModal.mock.calls[0][0].toJSON();
        expect(modal.custom_id).toBe('verifyOverrideCreate');
        expect(modal.components[1].component.default_values).toEqual([{ id: discordId, type: 'user' }]);
        expect(await VerificationOverrideModel.countDocuments()).toBe(0);
        expect(roles.add).not.toHaveBeenCalled();
    });

    it('shows a server override only on request and lets the admin review deletion without changing anything', async () => {
        await VerificationOverrideModel.create(serverOverride);
        const { run, interaction, choice, roles } = request('verifycheckOverride', ['verified']);
        const review = { ...choice, customId: 'verifyoverrideViewDelete', deferUpdate: jest.fn() };
        const cancel = { ...choice, customId: 'verifyoverrideCancel' };
        const view = { awaitMessageComponent: jest.fn().mockResolvedValueOnce(review).mockResolvedValueOnce(cancel) };
        choice.editReply.mockResolvedValue(view);

        const report = await run('menu');
        const { description } = report.embeds[0].toJSON();
        expect(description).toContain('Matched rule #2');
        expect(description).toContain('Server override active');
        expect(JSON.stringify(report)).not.toMatch(/private|2023/i);
        expect(report.components[0].toJSON().components).toMatchObject([{ label: 'View override', custom_id: choice.customId }]);
        expect(choice.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenLastCalledWith({ components: [] });
        const details = choice.editReply.mock.calls[0][0];
        expect(details.embeds[0].toJSON().description).toContain(profile.department);
        expect(details.components[0].toJSON().components[0].custom_id).toBe(review.customId);
        const deletion = choice.editReply.mock.calls[1][0].embeds[0].toJSON();
        expect(deletion.fields[1].value).toContain('Remove <@&verified>');
        expect(roles.remove).not.toHaveBeenCalled();
        expect(roles.add).not.toHaveBeenCalled();
        expect(await VerificationOverrideModel.countDocuments({ deleted: { $exists: false } })).toBe(1);
    });

    it('keeps global overrides private and still offers to create a server override', async () => {
        await VerificationOverrideModel.create({ ...serverOverride, guildId: 'GLOBAL', scope: OverrideScope.GLOBAL });
        const { run, choice } = request('verifycheckOverride', ['verified']);
        const report = await run();
        expect(report.embeds[0].toJSON().description).toContain('Matched rule #2');
        expect(JSON.stringify(report)).not.toMatch(/global|private|2023|override active/i);
        expect(report.components[0].toJSON().components).toMatchObject([{ label: 'Create override' }]);
        expect(choice.showModal).toHaveBeenCalledTimes(1);
        expect(choice.deferReply).not.toHaveBeenCalled();
    });

    it('rechecks server access before opening an existing override', async () => {
        await VerificationOverrideModel.create(serverOverride);
        const { run, choice, prompt } = request('verifycheckOverride');
        prompt.awaitMessageComponent.mockImplementation(async () => {
            const config = await GuildConfigModel.findOne({ guildId }).orFail();
            config.enableVerification = false;
            await config.save();
            return choice;
        });
        await run();
        expect(choice.editReply).toHaveBeenCalledWith(expect.stringContaining('Verification is not enabled'));
        expect(JSON.stringify(choice.editReply.mock.calls)).not.toMatch(/private|2023/i);
    });

    it.each(['menu', 'member', 'server'] as const)('refuses channel-only permissions on %s', async (entry) => {
        const { run, guild, interaction } = request();
        interaction.member.permissions = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
        expect(await run(entry)).toContain('Manage Roles');
        expect(guild.roles.fetch).not.toHaveBeenCalled();
        expect(guild.members.fetch).not.toHaveBeenCalled();
    });

    it.each(['verifycheckSync', 'verifycheckOverride'])('checks server permissions again before %s', async (action) => {
        const { run, choice, roles } = request(action);
        choice.member.permissions = new PermissionsBitField(PermissionFlagsBits.ManageRoles);
        await run();
        expect(choice.update).toHaveBeenCalledWith(
            expect.objectContaining({ content: expect.stringContaining('Manage Server'), components: [] })
        );
        expect(choice.showModal).not.toHaveBeenCalled();
        expect(roles.add).not.toHaveBeenCalled();
    });

    it('retires expired controls without syncing', async () => {
        const { run, prompt, interaction, roles } = request('verifycheckSync');
        prompt.awaitMessageComponent.mockRejectedValue({ code: DiscordjsErrorCodes.InteractionCollectorError });
        await run();
        expect(interaction.editReply).toHaveBeenLastCalledWith({ components: [] });
        expect(roles.add).not.toHaveBeenCalled();
    });

    it('rejects changed rules before either removing or granting a role', async () => {
        await UserModel.create(profile);
        const { run, prompt, choice, roles } = request('verifycheckSync', ['old']);
        prompt.awaitMessageComponent.mockImplementation(async () => {
            await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.rules.1.roles': [role('fallback')] } });
            return choice;
        });
        await run();
        const { description } = choice.editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(description).toContain('No roles were updated');
        expect(description).toMatch(/\/verifycheck.*select this member/);
        expect(roles.remove).not.toHaveBeenCalled();
        expect(roles.add).not.toHaveBeenCalled();
    });

    it('stops if a member becomes ineligible before confirmation', async () => {
        const { run, prompt, choice, roles } = request('verifycheckSync');
        prompt.awaitMessageComponent.mockImplementation(async () => {
            await BanModel.create({ guildId, userId: discordId, uwid: profile.uwid, bannedBy: 'admin' });
            return choice;
        });
        await run();
        expect(choice.editReply.mock.calls[0][0].embeds[0].toJSON().description).toContain('active ban');
        expect(roles.add).not.toHaveBeenCalled();
    });

    it('identifies a partial update without exposing the underlying error', async () => {
        await UserModel.create(profile);
        const { run, choice, roles } = request('verifycheckSync', ['old']);
        roles.add.mockRejectedValue(new Error('Private error'));
        await run();
        expect([...roles.cache.keys()]).toEqual([]);
        const result = choice.editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(result.description).toContain('Some roles changed. I couldn’t add <@&verified>');
        expect(result.description).toMatch(/\/verifycheck.*select this member/);
        expect(result.description).not.toContain('Private');
    });

    it('does not reveal the other account behind a ban or offer actions', async () => {
        await UserModel.create(profile);
        await BanModel.create({ guildId, uwid: profile.uwid, userId: 'privateOther', bannedBy: 'admin' });
        const { run, prompt } = request();
        const report = await run();
        expect(report.embeds[0].toJSON().description).toContain('active ban');
        expect(JSON.stringify(report)).not.toMatch(/private/i);
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
    });

    it('handles a departed member without offering a sync', async () => {
        const { run, guild, prompt } = request();
        guild.members.fetch.mockRejectedValue({ code: RESTJSONErrorCodes.UnknownMember });
        const report = await run();
        expect(report.embeds[0].toJSON().description).toContain('outside the server');
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
    });
});

describe('server setup checks', () => {
    it('checks roles without looking up members or probing a disabled moderation log', async () => {
        const { run, guild } = request();
        const report = await run('server');
        expect(report.embeds[0].toJSON().description).toContain('rules are valid');
        expect(guild.members.fetch).not.toHaveBeenCalled();
        expect(guild.channels.fetch).not.toHaveBeenCalled();
    });

    it('explains a missing Manage Roles permission even when the bot cannot sync', async () => {
        const { run, guild } = request();
        guild.members.me.permissions.remove(PermissionFlagsBits.ManageRoles);
        expect((await run('server')).embeds[0].toJSON().description).toContain('Manage Roles');
    });

    it('detects a deleted role even when cached, restricted roles and missing optional permissions', async () => {
        await GuildConfigModel.updateOne({ guildId }, { $set: { enableModlog: true, modlogChannelId: 'log' } });
        const { run, guild } = request();
        const live = new Map(guild.roles.cache);
        live.delete('old');
        live.set('verified', { ...role('verified'), editable: false });
        guild.roles.fetch.mockResolvedValue(live);
        guild.members.me.permissions.remove(PermissionFlagsBits.ManageNicknames);
        guild.channels.fetch.mockResolvedValue(null);
        const { description } = (await run('server')).embeds[0].toJSON();
        for (const issue of ['Missing role', 'old', '<@&verified>', 'Manage Nicknames', 'moderation log'])
            expect(description).toContain(issue);
    });

    it.each(['server', 'member'] as const)('gives the admin an actionable fix for invalid rules in the %s report', async (entry) => {
        await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.rules.0.matchType': 'invalid' } });
        const { run } = request();
        const { description } = (await run(entry)).embeds[0].toJSON();
        expect(description).toMatch(/Rule #1.*department match.*\/verifyrules/);
        expect(description).not.toMatch(/ask an admin/i);
    });

    it.each([
        [{ enableVerification: false }, '/config'],
        [{ verificationRules: { rules: [] } }, '/verifyrules'],
    ] as const)('points to the fix for %j', async (settings, hint) => {
        await GuildConfigModel.updateOne({ guildId }, { $set: settings });
        const { run } = request();
        expect((await run('server')).embeds[0].toJSON().description).toContain(hint);
    });
});
