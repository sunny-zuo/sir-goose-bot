import {
    ButtonInteraction,
    ComponentType,
    MessageFlags,
    ChatInputCommandInteraction,
    Collection,
    DiscordjsErrorCodes,
    MessageComponentInteraction,
    ModalSubmitInteraction,
} from 'discord.js';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { connect, connection } from 'mongoose';
import type Client from '#src/Client';
import { VerificationView } from '#commands/chat/admin/configViews/verificationView';
import { VerifyRulesButton } from '#src/interactions/button/verifyRulesButton';
import { VerifyRulesModalSubmitInteractionHandler } from '#src/interactions/modal/verifyRulesModalSubmitInteractionHandler';
import { AdminConfigCache } from '#util/adminConfigCache';
import { GuildConfigCache } from '#util/guildConfigCache';
import { verificationRulesMessage } from '#src/interactions/ruleImport/panel';
import GuildConfigModel from '#models/guildConfig.model';
import UserModel from '#models/user.model';
import * as assignments from '#services/roleAssignmentService';
import { offerBulkSync, VerifyAll } from './verifyall';
import { VerifyRules } from './verifyrules';

jest.mock('#util/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

const guildId = 'test';
const oldRole = { id: 'old', name: 'Old' };
const currentRole = { id: 'current', name: 'Current' };
const previous = {
    baseYear: 2023,
    rules: [{ department: 'any', matchType: 'anything', yearMatch: 'all', roles: [oldRole] }],
};
const newRules = { v: 2, rules: [{ department: 'any', match: 'anything', yearMatch: 'all', roles: ['Current'] }] };

it('opens a Discord label-based modal that the rules importer can read', async () => {
    const showModal = jest.fn();
    const interaction = { inCachedGuild: () => true, member: { permissions: { has: () => true } }, showModal };
    await new VerifyRulesButton({} as Client).execute(interaction as unknown as ButtonInteraction);
    expect(showModal.mock.calls[0][0].toJSON()).toMatchObject({
        custom_id: 'verifyRulesModal',
        components: [
            { type: ComponentType.Label, component: { type: ComponentType.TextInput, custom_id: 'ruleStringInput', required: false } },
            {
                type: ComponentType.Label,
                component: { type: ComponentType.FileUpload, custom_id: 'ruleFile', required: false, max_values: 1 },
            },
        ],
    });
});

function request(action: string) {
    const add = jest.fn().mockResolvedValue(undefined);
    const remove = jest.fn().mockResolvedValue(undefined);
    const member = { id: '1', user: { bot: false }, roles: { add, remove, cache: new Map([['old', oldRole]]) } };
    const members = new Map([[member.id, member]]);
    const roles = new Collection([oldRole, currentRole].map((role) => [role.id, { ...role, editable: true }]));
    const guild = {
        id: guildId,
        members: { fetch: jest.fn((request?: { user: string }) => Promise.resolve(request ? members.get(request.user) : members)) },
        roles: { cache: roles, fetch: jest.fn().mockResolvedValue(roles) },
    };
    Object.assign(member, { guild });
    const progress = { edit: jest.fn().mockResolvedValue(undefined) };
    const choice = {
        customId: action,
        guild,
        user: { id: '1' },
        inCachedGuild: () => true,
        member: { permissions: { has: jest.fn().mockReturnValue(true) } },
        deferUpdate: jest.fn().mockResolvedValue(undefined),
        update: jest.fn().mockResolvedValue(undefined),
        editReply: jest.fn((update) => (update.content === null ? progress.edit(update) : Promise.resolve(progress))),
        followUp: jest.fn().mockResolvedValue(undefined),
    };
    const prompt = { awaitMessageComponent: jest.fn().mockResolvedValue(choice) };
    const command = {
        guild,
        user: choice.user,
        member: choice.member,
        reply: jest.fn(),
        inCachedGuild: () => true,
        deferReply: jest.fn().mockResolvedValue(undefined),
        editReply: jest.fn().mockResolvedValue(prompt),
        fields: {
            fields: new Map([['ruleStringInput', {}]]),
            getUploadedFiles: jest.fn(),
            getTextInputValue: jest.fn().mockReturnValue(JSON.stringify(newRules)),
        },
    };
    const save = {
        ...choice,
        customId: 'saveRules',
        isButton: () => true,
        isUserSelectMenu: () => false,
        editReply: jest.fn().mockResolvedValue(prompt),
    };
    const preview = { awaitMessageComponent: jest.fn().mockResolvedValue(save) };
    const interaction = { ...command, editReply: jest.fn().mockResolvedValue(preview) };
    const reports = () => progress.edit.mock.calls.map(([edit]) => edit.embeds[0].toJSON());
    return { command, interaction, save, preview, choice, progress, reports, add, remove, prompt, member, members };
}

describe('verification configuration and bulk confirmations', () => {
    let mongo: MongoMemoryServer;
    beforeAll(async () => {
        mongo = await MongoMemoryServer.create();
        await connect(mongo.getUri());
        await UserModel.create({ discordId: '1', verified: true, department: 'SE', uwid: 'abc', o365CreatedDate: new Date('2023-06-01') });
    }, 60000);
    afterAll(async () => {
        await connection.close();
        await mongo.stop();
    });
    beforeEach(async () => {
        await GuildConfigModel.deleteMany({});
        await GuildConfigModel.create({ guildId, enableVerification: true, verificationRules: previous });
    });
    afterEach(() => jest.restoreAllMocks());

    it('shows a new server an empty state instead of JSON the builder would reject', () => {
        const config = new GuildConfigModel({ guildId, enableVerification: true });
        const message = verificationRulesMessage(config);
        expect(message.flags).toBe(MessageFlags.IsComponentsV2);
        expect(message.pages[0].toJSON()).toMatchObject({ content: expect.stringContaining('Set up') });
        expect(message.footer[0].toJSON()).toMatchObject({
            components: [{ url: 'https://sebot.sunnyzuo.com/' }, { custom_id: 'verifyRules' }],
        });
        expect(message.files).toBeUndefined();
    });

    it('shows the same private, copyable rules from the command and the config button', async () => {
        const { command: panel } = request('skip');
        await new VerifyRules({} as Client).execute(panel as unknown as ChatInputCommandInteraction);
        const collector = { on: jest.fn() };
        const screen = { guildId, update: jest.fn(), message: { createMessageComponentCollector: () => collector } };
        await VerificationView.render(screen as unknown as MessageComponentInteraction, () => true);
        await collector.on.mock.calls[0][1]({ ...panel, customId: 'configVerificationViewRules' });

        expect(panel.deferReply).toHaveBeenCalledTimes(2);
        expect(panel.editReply).toHaveBeenCalledTimes(2);
        for (const [options] of panel.deferReply.mock.calls) expect(options.flags).toBe(MessageFlags.Ephemeral);
        for (const [reply] of panel.editReply.mock.calls) {
            expect(reply.allowedMentions).toEqual({ parse: [] });
            expect(reply.components[1].toJSON()).toMatchObject({
                items: [{ components: [{ content: expect.stringContaining('"roles":["Old"]') }] }],
            });
            expect(reply.components[2].toJSON().components[1].custom_id).toBe('verifyRules');
        }
    });

    it('imports and exports unverified-only rules with rollout flags off and removes those roles from linked members', async () => {
        jest.spyOn(AdminConfigCache, 'getConfig').mockResolvedValue('false');
        const { interaction, save, remove, add, reports } = request('sync');
        interaction.fields.getTextInputValue.mockReturnValue(JSON.stringify({ v: 2, rules: [], unverified: { roles: ['Old'] } }));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);

        const saved = await GuildConfigCache.fetchConfig(guildId, true);
        expect(saved.verificationRules?.rules).toHaveLength(0);
        expect(saved.verificationRules?.unverified?.roles.map(({ id }) => id)).toEqual(['old']);
        expect(verificationRulesMessage(saved).footer[0].toJSON()).toMatchObject({
            items: [{ components: [{ content: expect.stringContaining('"unverified":{"roles":["Old"]}') }] }],
        });
        const prompt = save.editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(prompt.description).toContain('**Unverified roles**  <@&old>');
        expect(prompt.description.match(/<@&old>/g)).toHaveLength(1);
        expect(prompt.description).toContain('keep all existing roles');
        expect(add).not.toHaveBeenCalled();
        expect(remove).toHaveBeenCalledWith('old', expect.any(String));
        expect(reports()[1].description).toContain('Updated 1 member.');
    });

    it('lists a shared role once and keeps it when the first matching rule grants it', async () => {
        const { interaction, save, remove, add } = request('sync');
        const rule = { ...newRules.rules[0], roles: ['Old', 'Current'] };
        interaction.fields.getTextInputValue.mockReturnValue(JSON.stringify({ v: 2, rules: [rule], unverified: { roles: ['Old'] } }));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);

        const description = save.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description.match(/<@&old>/g)).toHaveLength(1);
        expect(description).toContain('**Unverified roles**  <@&old>');
        expect(description).toContain('**Other roles to sync**  <@&current>');
        expect(remove).not.toHaveBeenCalled();
        expect(add).toHaveBeenCalledWith('current', expect.any(String));
    });

    it('clears omitted unverified roles and discloses the released role without changing existing members on skip', async () => {
        await GuildConfigModel.updateOne(
            { guildId },
            { $set: { 'verificationRules.rules': [], 'verificationRules.unverified.roles': [oldRole] } }
        );
        const { interaction, save, remove, add } = request('skip');
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        const saved = await GuildConfigCache.fetchConfig(guildId, true);
        expect(saved.verificationRules?.unverified?.roles ?? []).toHaveLength(0);
        expect(saved.verificationRules?.rules[0].roles[0].id).toBe('current');
        expect(save.editReply.mock.calls[0][0].embeds[0].toJSON().description).toContain('**Removed from the rules**  <@&old>');
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('refuses a submission when the admin lost server permissions after opening the form', async () => {
        const { interaction } = request('sync');
        interaction.member.permissions.has.mockReturnValue(false);
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
        expect(interaction.guild.roles.fetch).not.toHaveBeenCalled();
        expect((await GuildConfigCache.fetchConfig(guildId, true)).verificationRules?.rules[0].roles[0].id).toBe('old');
    });

    it('requires server permissions again before syncing roles', async () => {
        const { command: interaction, choice } = request('sync');
        choice.member.permissions.has.mockReturnValue(false);
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        expect(choice.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('permissions') }));
        expect(interaction.guild.members.fetch).not.toHaveBeenCalled();
    });

    it('leaves the current rules intact if Discord roles cannot be loaded', async () => {
        const { interaction, prompt } = request('sync');
        interaction.guild.roles.fetch.mockRejectedValueOnce(new Error('offline'));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        expect(interaction.editReply).toHaveBeenCalledWith(
            expect.objectContaining({ content: expect.stringContaining('couldn’t finish') })
        );
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
        const config = await GuildConfigModel.findOne({ guildId });
        expect(config?.verificationRules?.rules[0].roles[0].id).toBe('old');
    });

    it.each([true, false])('shows the override shortcut when verification is enabled (%s)', async (enabled) => {
        jest.spyOn(GuildConfigCache, 'fetchConfig').mockResolvedValue({
            guildId,
            enableVerification: enabled,
            enablePins: false,
            enableModlog: false,
            prefix: '$',
            verificationRules: previous,
        });
        const update = jest.fn();
        const message = { createMessageComponentCollector: () => ({ on: jest.fn() }) };
        await VerificationView.render({ guildId, update, message } as unknown as MessageComponentInteraction, () => true);
        const { description } = update.mock.calls[0][0].embeds[0].toJSON();
        expect(description.includes('/verifyoverride')).toBe(enabled);
        expect(description.includes('/verifycheck')).toBe(enabled);
    });

    it.each([true, false])(
        'rechecks toggle permissions and retains rules saved after /config was opened (allowed = %s)',
        async (allowed) => {
            const collector = { on: jest.fn(), stop: jest.fn() };
            const message = { createMessageComponentCollector: () => collector };
            const screen = { guildId, update: jest.fn(), message } as unknown as MessageComponentInteraction;
            await VerificationView.render(screen, () => true);
            const onClick = collector.on.mock.calls[0][1];
            const changed = await GuildConfigModel.findOne({ guildId });
            changed!.verificationRules!.rules[0].roles = [currentRole];
            await changed!.save();
            const toggle = {
                ...screen,
                inCachedGuild: () => true,
                memberPermissions: { has: () => true },
                member: { permissions: { has: () => allowed } },
                customId: 'configVerificationDisable',
                reply: jest.fn(),
            };
            await onClick(toggle);
            if (!allowed) expect(toggle.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
            for (const refresh of [false, true]) {
                const config = await GuildConfigCache.fetchConfig(guildId, refresh);
                expect(config.enableVerification).toBe(!allowed);
                expect(config.verificationRules?.rules[0].roles[0].id).toBe('current');
            }
        }
    );

    it.each(['skip', 'sync', 'cleanup'])('handles an imported ruleset with explicit choice %s', async (action) => {
        const { interaction, save, add, remove, reports } = request(action);
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);
        const config = await GuildConfigCache.fetchConfig(guildId);
        expect(config.verificationRules?.rules[0].roles[0].id).toBe('current');
        const offered = save.editReply.mock.calls[0][0].embeds[0].data.description;
        expect(offered).toContain('<@&old>');
        expect(offered).toContain('manually');
        expect(add).toHaveBeenCalledTimes(action === 'skip' ? 0 : 1);
        expect(remove).toHaveBeenCalledTimes(action === 'cleanup' ? 1 : 0);
        if (action === 'cleanup') expect(remove).toHaveBeenCalledWith('old', expect.any(String));
        if (action !== 'skip') expect(reports()[1].description).toContain('Updated 1 member.');
    });

    it('limits the prompt to the initiating admin and clears the buttons when time expires', async () => {
        const { command: interaction, prompt } = request('sync');
        prompt.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        const { filter } = prompt.awaitMessageComponent.mock.calls[0][0];
        expect(filter({ user: { id: 'other' } })).toBe(false);
        expect(filter({ user: interaction.user })).toBe(true);
        expect(interaction.guild.members.fetch).not.toHaveBeenCalled();
        expect(interaction.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ components: [] }));
    });

    it.each([true, false])('discloses roles released while repairing invalid rules (enabled = %s)', async (enableVerification) => {
        const brokenRule = { ...previous.rules[0], yearMatch: 'equal', year: undefined, roles: [oldRole, currentRole] };
        await GuildConfigModel.updateOne(
            { guildId },
            { $set: { enableVerification, 'verificationRules.baseYear': -1, 'verificationRules.rules': [...previous.rules, brokenRule] } }
        );
        const { interaction, save, prompt, add, remove } = request('cleanup');
        if (!enableVerification)
            prompt.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);

        const description = save.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description.match(/<@&old>/g)).toHaveLength(1);
        if (enableVerification) {
            expect(description).toContain('**Removed from the rules**  <@&old>\n');
            expect(remove).toHaveBeenCalledTimes(1);
            expect(remove).toHaveBeenCalledWith('old', expect.any(String));
            expect(add).toHaveBeenCalledWith('current', expect.any(String));
        } else {
            expect(prompt.awaitMessageComponent).toHaveBeenCalledTimes(1);
            expect(description).not.toContain('<@&current>');
            expect(remove).not.toHaveBeenCalled();
            expect(add).not.toHaveBeenCalled();
        }
    });

    it('warns about released roles when an unverified role disappears between import and sync', async () => {
        const { interaction, save, prompt } = request('cleanup');
        const { roles } = interaction.guild;
        const atImport = roles.cache.clone();
        atImport.set('gone', { id: 'gone', name: 'Waiting', editable: true });
        roles.fetch.mockResolvedValueOnce(atImport).mockResolvedValueOnce(atImport);
        interaction.fields.getTextInputValue.mockReturnValue(JSON.stringify({ ...newRules, unverified: { roles: ['Waiting'] } }));
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);

        const reply = save.editReply.mock.calls[0][0];
        expect(reply.embeds[0].toJSON().description).toContain('Waiting');
        expect(reply.embeds[0].toJSON().description).toContain('**Removed from the rules**  <@&old>\nMembers keep these roles.');
        expect(reply.components).toEqual([]);
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
        expect(interaction.guild.members.fetch).not.toHaveBeenCalledWith();
    });

    it('leaves cached and saved rules intact when an unverified role is missing on import', async () => {
        const { interaction, prompt } = request('sync');
        interaction.fields.getTextInputValue.mockReturnValue(JSON.stringify({ ...newRules, unverified: { roles: ['Missing'] } }));
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);
        const description = interaction.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description).toContain('unverified roles');
        expect(description).toContain('Missing');
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
        for (const refresh of [false, true]) {
            const config = await GuildConfigCache.fetchConfig(guildId, refresh);
            expect(config.verificationRules?.rules[0].roles[0].id).toBe('old');
        }
    });

    it('rejects a confirmation if the rules changed while the prompt was open', async () => {
        const { command: interaction, prompt, choice } = request('sync');
        prompt.awaitMessageComponent.mockImplementationOnce(async () => {
            await GuildConfigModel.updateOne({ guildId }, { $set: { 'verificationRules.rules.0.roles': [currentRole] } });
            return choice;
        });
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        expect(interaction.guild.members.fetch).not.toHaveBeenCalled();
        expect(choice.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('changed') }));
    });

    it('stops before changing a member if the rules change after confirmation', async () => {
        const { interaction, reports, add, remove, members } = request('cleanup');
        interaction.guild.members.fetch.mockResolvedValueOnce(members.get('1')!).mockImplementationOnce(async () => {
            const config = await GuildConfigCache.fetchOrCreate(guildId);
            config.verificationRules = previous;
            await config.save();
            return members;
        });
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(reports()[1].description).toContain('settings changed');
    });

    it('counts individual write failures without reporting a successful sync', async () => {
        const { interaction, reports, add, choice } = request('sync');
        add.mockRejectedValueOnce(new Error('Discord rejected the update'));
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);
        expect(reports()[1].title).toBe('Some roles still need attention');
        expect(reports()[1].description).toContain('I couldn’t finish updating 1 member');
        expect(reports()[1].description).toContain('`/verifyall`');
        expect(reports()[1].description).not.toContain('<@1>');
        const details = choice.followUp.mock.calls[0][0];
        expect(details.flags).toBe(MessageFlags.Ephemeral);
        expect(details.allowedMentions).toEqual({ parse: [] });
        expect(details.embeds[0].toJSON().description).toContain('<@1> — I couldn’t add <@&current>');
        expect(add).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
        'privately lists three failures and an overflow count, excluding blocked and skipped members (stopped = %s)',
        async (stopped) => {
            const { command: interaction, reports, choice, member, members } = request('sync');
            for (const id of ['2', '3', '4', '5', '6']) members.set(id, { ...member, id });
            if (stopped) members.set('7', { ...member, id: '7' });
            const results: Record<string, assignments.AssignmentResult> = {
                '1': { success: false, error: 'banned', bannedUserId: 'other-account' },
                '2': { success: false, error: 'unverified' },
                '7': { success: false, error: 'settings-changed' },
            };
            const failure: assignments.AssignmentResult = { success: false, error: 'partial-update', action: 'remove', roleId: 'old' };
            jest.spyOn(assignments, 'assignGuildRoles').mockImplementation((_guild, id) => Promise.resolve(results[id] ?? failure));
            await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
            const publicResult = reports()[1].description;
            expect(publicResult).toContain(stopped ? 'settings changed' : 'updating 4 members');
            expect(publicResult).not.toMatch(/<@|blocked|other-account|unverified/i);
            expect(choice.followUp).toHaveBeenCalledTimes(1);
            const { embeds, flags, allowedMentions } = choice.followUp.mock.calls[0][0];
            expect(flags).toBe(MessageFlags.Ephemeral);
            expect(allowedMentions).toEqual({ parse: [] });
            const details = embeds[0].toJSON().description;
            expect(details).toContain('<@3> — Some roles changed. I couldn’t remove <@&old>');
            expect(details).toContain('<@4>');
            expect(details).toContain('<@5>');
            expect(details).toContain('1 more');
            expect(details).not.toMatch(/<@[1267]>|ban|other-account|unverified/i);
        }
    );

    it('keeps failures private and the public result intact if the private follow-up expires', async () => {
        const { interaction, reports, choice, add } = request('sync');
        add.mockRejectedValueOnce(new Error('Permissions'));
        choice.followUp.mockRejectedValueOnce(new Error('Expired interaction'));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        expect(choice.followUp).toHaveBeenCalledTimes(1);
        expect(reports()).toHaveLength(2);
        expect(reports()[1].title).toBe('Some roles still need attention');
        expect(reports()[1].description).not.toContain('<@1>');
    });

    it.each(['prompt', 'confirmation'])('stops if Discord omits a cached active role at %s', async (stage) => {
        const { command: interaction, choice, prompt, add, remove } = request('sync');
        const { roles } = interaction.guild;
        const missing = roles.cache.clone();
        missing.delete('old');
        if (stage === 'confirmation') roles.fetch.mockResolvedValueOnce(roles.cache);
        roles.fetch.mockResolvedValueOnce(missing);
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        expect(interaction.guild.members.fetch).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        if (stage === 'prompt') expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
        else expect(choice.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('changed') }));
    });

    it('does not remove released roles if an assignment target vanished before confirmation', async () => {
        const { interaction, choice, add, remove } = request('cleanup');
        const { roles } = interaction.guild;
        const missing = roles.cache.clone();
        missing.delete('current');
        roles.fetch
            .mockResolvedValueOnce(roles.cache)
            .mockResolvedValueOnce(roles.cache)
            .mockResolvedValueOnce(roles.cache)
            .mockResolvedValueOnce(missing);
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);
        expect(choice.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('changed') }));
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('mentions a role that exists but is above the bot and names a deleted role by its saved ID', async () => {
        const { command: interaction, prompt } = request('sync');
        const config = await GuildConfigModel.findOne({ guildId });
        config!.verificationRules!.rules[0].roles = [oldRole, currentRole];
        await config!.save();
        interaction.guild.roles.cache.get('current')!.editable = false;
        interaction.guild.roles.cache.delete('old');
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        const description = interaction.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description).toContain('<@&current>');
        expect(description).toContain('`Old` (old)');
        expect(description).not.toContain('<@&old>');
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
    });

    it.each(['skip', 'sync'])(
        'enables verification from the private receipt and waits for an explicit sync decision (%s)',
        async (action) => {
            await GuildConfigModel.deleteMany({});
            const { interaction, save, prompt, add, remove, reports } = request(action);
            const enable = { ...save, customId: 'enableVerification', editReply: jest.fn().mockResolvedValue(prompt) };
            const receipt = { awaitMessageComponent: jest.fn().mockResolvedValue(enable) };
            save.editReply.mockResolvedValueOnce(receipt);
            await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);

            const saved = save.editReply.mock.calls[0][0];
            expect(saved.embeds[0].toJSON().title).toBe('Rules saved');
            expect(saved.components[0].toJSON().components).toMatchObject([
                { custom_id: 'enableVerification', label: 'Enable verification' },
            ]);
            const { filter } = receipt.awaitMessageComponent.mock.calls[0][0];
            expect(filter({ user: { id: 'other' } })).toBe(false);
            expect(filter(interaction)).toBe(true);
            const enabled = enable.editReply.mock.calls[0][0];
            expect(enabled.embeds[0].toJSON().title).toBe('Verification enabled');
            expect(enabled.components[0].toJSON().components).toMatchObject([{ label: 'Sync now' }, { label: 'Done' }]);
            for (const refresh of [false, true]) {
                const config = await GuildConfigCache.fetchConfig(guildId, refresh);
                expect(config.enableVerification).toBe(true);
                expect(config.verificationRules?.rules[0].roles[0].id).toBe('current');
                expect(config.previousVerificationRules).toBeUndefined();
            }
            expect(add).toHaveBeenCalledTimes(action === 'sync' ? 1 : 0);
            expect(remove).not.toHaveBeenCalled();
            if (action === 'sync') expect(reports()[1].title).toBe('Sync complete');
        }
    );

    it.each(['permissions', 'settings', 'role'])('keeps the saved rules and declines activation after a change in %s', async (change) => {
        await GuildConfigModel.updateOne({ guildId }, { enableVerification: false });
        const { interaction, save, add, remove, prompt } = request('sync');
        const enable = { ...save, customId: 'enableVerification', update: jest.fn(), editReply: jest.fn() };
        save.editReply.mockResolvedValueOnce({
            awaitMessageComponent: async () => {
                if (change === 'permissions') enable.member.permissions.has.mockReturnValue(false);
                if (change === 'settings')
                    await GuildConfigModel.updateOne({ guildId }, { $set: { prefix: '!', updatedAt: new Date(0) } }, { timestamps: false });
                if (change === 'role') interaction.guild.roles.cache.delete('current');
                return enable;
            },
        });
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        const reply = (change === 'permissions' ? enable.update : enable.editReply).mock.calls[0][0];
        expect(reply.components).toEqual([]);
        const description = reply.embeds[0].toJSON().description;
        expect(description).toMatch(change === 'permissions' ? /Manage Roles/ : change === 'settings' ? /settings changed/ : /Current/);
        const stored = await GuildConfigCache.fetchConfig(guildId, true);
        expect(stored.enableVerification).toBe(false);
        expect(stored.verificationRules?.rules[0].roles[0].id).toBe('current');
        expect(stored.previousVerificationRules?.rules[0].roles[0].id).toBe('old');
        expect(prompt.awaitMessageComponent).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('reports that verification is on if the follow-up sync prompt fails', async () => {
        await GuildConfigModel.updateOne({ guildId }, { enableVerification: false });
        const { interaction, save, add, remove } = request('sync');
        const enable = { ...save, customId: 'enableVerification', editReply: jest.fn().mockRejectedValueOnce(new Error('Unavailable')) };
        save.editReply.mockResolvedValueOnce({ awaitMessageComponent: jest.fn().mockResolvedValue(enable) });
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);

        expect((await GuildConfigCache.fetchConfig(guildId, true)).enableVerification).toBe(true);
        const failure = enable.editReply.mock.calls[1][0];
        expect(failure.embeds[0].toJSON().description).toContain('Verification is on');
        expect(failure.components).toEqual([]);
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    it('preserves the released role notice when the enable shortcut expires', async () => {
        const { interaction, save, prompt } = request('sync');
        prompt.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
        await GuildConfigModel.updateOne({ guildId }, { enableVerification: false });
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        const { description, footer } = save.editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(description).toContain('Verification is off');
        expect(description).toContain('no longer add or remove <@&old>');
        expect(description).toContain('Members who have it keep it.');
        expect(footer).toBeUndefined();
        const expired = save.editReply.mock.calls[1][0];
        expect(expired.components).toEqual([]);
        expect(expired.embeds[0].toJSON().description).toMatch(/\/config[\s\S]*<@&old>/);
        expect((await GuildConfigCache.fetchConfig(guildId, true)).enableVerification).toBe(false);
    });

    it('omits deleted roles from a disabled import confirmation', async () => {
        const { interaction, save, prompt } = request('sync');
        prompt.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
        await GuildConfigModel.updateOne({ guildId }, { enableVerification: false });
        interaction.guild.roles.cache.delete('old');
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        const description = save.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description).toContain('Verification is off');
        expect(description).not.toContain('<@&old>');
    });

    it('only lists roles that verification really releases when a legacy server imports while disabled', async () => {
        const { interaction, save, prompt } = request('sync');
        prompt.awaitMessageComponent.mockRejectedValueOnce({ code: DiscordjsErrorCodes.InteractionCollectorError });
        const legacy = { id: '865768247366385664', name: 'Unverified' };
        interaction.guild.id = '767143197813112833';
        interaction.guild.roles.cache.set(legacy.id, { ...legacy, editable: true });
        await GuildConfigModel.create({
            guildId: interaction.guild.id,
            enableVerification: false,
            verificationRules: { ...previous, rules: [{ ...previous.rules[0], roles: [oldRole, legacy] }] },
        });
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        const description = save.editReply.mock.calls[0][0].embeds[0].toJSON().description;
        expect(description).toContain('no longer add or remove <@&old>');
        expect(description).not.toContain(legacy.id);
    });

    it('/verifyall adds unverified roles alongside manual verification without removing any roles', async () => {
        const config = await GuildConfigModel.findOne({ guildId }).orFail();
        config.verificationRules!.unverified = { roles: [currentRole] };
        await config.save();
        const { command: interaction, members, member, add, remove, reports } = request('sync');
        const unlinked = { ...member, id: '2', roles: { ...member.roles, add: jest.fn(), remove: jest.fn() } };
        members.set(unlinked.id, unlinked);

        await new VerifyAll({} as Client).execute(interaction as unknown as ChatInputCommandInteraction);
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(unlinked.roles.add).toHaveBeenCalledWith('current', expect.any(String));
        expect(unlinked.roles.remove).not.toHaveBeenCalled();
        expect(reports()[1].description).toContain('Updated 1 member. 1 already up to date.');
    });

    it.each(['skip', 'sync', 'cleanup'])('only cleans up verified members after importing unverified roles (%s)', async (action) => {
        const { interaction, save, members, member, add, remove, reports } = request(action);
        const unlinked = { ...member, id: '2', roles: { ...member.roles, add: jest.fn(), remove: jest.fn() } };
        members.set(unlinked.id, unlinked);
        interaction.fields.getTextInputValue.mockReturnValue(JSON.stringify({ v: 2, rules: [], unverified: { roles: ['Current'] } }));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);

        const prompt = save.editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(prompt.description).toContain('verified members only');
        expect(add).not.toHaveBeenCalled();
        expect(remove).toHaveBeenCalledTimes(action === 'cleanup' ? 1 : 0);
        if (action === 'cleanup') expect(remove).toHaveBeenCalledWith('old', expect.any(String));
        expect(unlinked.roles.remove).not.toHaveBeenCalled();
        if (action === 'skip') {
            expect(unlinked.roles.add).not.toHaveBeenCalled();
            expect(reports()).toHaveLength(0);
        } else {
            expect(unlinked.roles.add).toHaveBeenCalledWith('current', expect.any(String));
            expect(reports()[1].description).toContain(action === 'cleanup' ? 'Updated 2 members.' : 'Updated 1 member.');
        }
    });

    it('skips unverified members in cleanup and success totals when no unverified roles are configured', async () => {
        const { interaction, members, member, add, remove, reports, choice } = request('cleanup');
        members.set('2', { ...member, id: '2' });
        const clock = jest.spyOn(Date, 'now');
        let time = Date.now();
        clock.mockImplementation(() => (time += 9000));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(add).toHaveBeenCalledTimes(1);
        const [start, middle, finish] = reports();
        expect(start.description).toContain('░'.repeat(20));
        expect(start.description).toContain('0/2 members processed');
        expect(middle.description).toContain('█'.repeat(10) + '░'.repeat(10));
        expect(middle.description).toContain('1/2 members processed');
        expect(finish.title).toBe('Sync complete');
        expect(finish.description).toContain('2/2 members processed');
        expect(choice.followUp).not.toHaveBeenCalled();
        expect(finish.description).toContain('Updated 1 member.');
        expect(finish.description).not.toMatch(/skipped|failed|blocked/i);
    });

    it('does not claim to keep a legacy role still removed by the active sync policy', async () => {
        const { command: interaction, prompt } = request('skip');
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction, { title: 'Rules saved', released: [oldRole] });
        const { embeds, components } = interaction.editReply.mock.calls[0][0];
        expect(embeds[0].data.description).not.toContain('Members keep');
        expect(components[0].components.map((button: { data: { custom_id: string } }) => button.data.custom_id)).toEqual(['sync', 'skip']);
        expect(prompt.awaitMessageComponent).toHaveBeenCalledTimes(1);
    });

    it('handles a server with no eligible members without claiming any role updates', async () => {
        const { command: interaction, members, add, remove, reports } = request('sync');
        members.clear();
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        expect(add).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(reports()).toEqual([expect.objectContaining({ title: 'Sync complete', description: 'No eligible members to update.' })]);
    });

    it.each([true, false])('retries a failed read once with fresh member data (recovers = %s)', async (recovers) => {
        const { command: interaction, members, reports, member } = request('sync');
        const { fetch } = interaction.guild.members;
        fetch.mockResolvedValueOnce(members).mockRejectedValueOnce(new Error('Temporary failure'));
        if (recovers) fetch.mockResolvedValueOnce(member);
        else fetch.mockRejectedValueOnce(new Error('Still unavailable'));
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(fetch).toHaveBeenLastCalledWith({ user: '1', force: true });
        expect(reports()[1].description).toContain(recovers ? 'already up to date' : 'I couldn’t finish updating 1 member');
    });

    it('warns that a partial cleanup needs manual review without replaying the writes', async () => {
        const { interaction, add, remove, reports } = request('cleanup');
        add.mockRejectedValueOnce(new Error('Permissions'));
        await new VerifyRulesModalSubmitInteractionHandler({} as Client).execute(interaction as unknown as ModalSubmitInteraction);
        expect(add).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(reports()[1].description).toContain('Check old roles manually');
    });

    it('completes an approved cleanup even when the progress message is deleted', async () => {
        const { interaction, progress, add, remove, members, member, reports } = request('cleanup');
        await UserModel.create({
            discordId: '3',
            verified: true,
            department: 'CS',
            uwid: 'other',
            o365CreatedDate: new Date('2023-06-01'),
        });
        members.set('3', { ...member, id: '3' });
        progress.edit.mockRejectedValue(new Error('message deleted'));
        const clock = jest.spyOn(Date, 'now');
        let now = Date.now();
        clock.mockImplementation(() => (now += 9000));
        const handler = new VerifyRulesModalSubmitInteractionHandler({} as Client);
        await handler.execute(interaction as unknown as ModalSubmitInteraction);
        expect(reports()[2].description).toContain('2/2 members processed');
        expect(add).toHaveBeenCalledTimes(2);
        expect(remove).toHaveBeenCalledTimes(2);
    });

    it('keeps the interruption message as the final progress update', async () => {
        const { command: interaction, progress, reports } = request('sync');
        interaction.guild.members.fetch.mockRejectedValueOnce(new Error('Could not fetch guild members'));
        await offerBulkSync(interaction as unknown as ChatInputCommandInteraction);
        expect(progress.edit).toHaveBeenCalledTimes(1);
        expect(reports()[0].title).toBe('Sync stopped');
    });
});
