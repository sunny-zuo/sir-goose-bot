import { recordDelivery, recordEntry } from '#src/observability/metrics';
import { issueVerificationLink } from '#services/verificationLinks';
import {
    ButtonInteraction,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    ButtonStyle,
    MessageFlags,
    PermissionsBitField,
    ChatInputCommandInteraction,
} from 'discord.js';
import UserModel from '#models/user.model';
import Client from '#src/Client';
import { assignAllRoles, assignGuildRoles } from '#services/roleAssignmentService';
import { verifiedProfile } from '#services/verificationIdentity';
import { GuildConfigCache } from './guildConfigCache';
import { describeProblem, memberSyncSummary, roleMentions, verificationSetupHint } from './roleMessages';
import { Modlog } from './modlog';
import { logger } from '#util/logger';

function verificationResponse(url: string, isReverify: boolean) {
    const button = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setLabel('Verify').setStyle(ButtonStyle.Link).setURL(url),
        new ButtonBuilder().setCustomId('verificationLearnMore').setLabel('Learn More').setStyle(ButtonStyle.Secondary)
    );

    const embed = new EmbedBuilder()
        .setTitle(isReverify ? 'Refresh your Waterloo profile' : 'Verify with Waterloo')
        .setColor('Blue')
        .setDescription(
            [
                'Select **Verify** and sign in to Microsoft with your Waterloo account.',
                isReverify
                    ? 'This replaces any previously linked Waterloo profile and checks your roles across servers.'
                    : 'Sir Goose uses your Waterloo profile to check which roles you get in each server.',
                '**Keep this link private.** Only use a link you requested yourself.',
            ].join('\n\n')
        );

    return { embeds: [embed], components: [button] };
}

type VerificationInteraction = ChatInputCommandInteraction | ButtonInteraction;

// Every entry point, including existing server buttons, must have a private reply before issuing a link.
export async function sendVerificationReplies(
    client: Client,
    interaction: VerificationInteraction,
    command: 'verify' | 'reverify' = 'verify'
): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        if (interaction.guild && (await GuildConfigCache.fetchConfig(interaction.guild.id)).enableVerification === false) {
            const hint = interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild) ? `\n${verificationSetupHint}` : '';
            const embed = new EmbedBuilder().setDescription(`This server does not have verification enabled.${hint}`).setColor('Yellow');
            await interaction.editReply({ embeds: [embed] });
            return;
        }
        if (command === 'reverify') await sendVerificationLink(interaction, true);
        else await syncOrRequestLink(client, interaction);
    } catch (error) {
        recordEntry('request_failed');
        // Discord errors can include the original request body and its private URL.
        logger.error({ server: interaction.guild?.name, err: error }, 'Could not complete verification request');
        const embed = new EmbedBuilder()
            .setTitle('Verification temporarily unavailable')
            .setDescription(`Please try \`/${command}\` again in a few minutes.`)
            .setColor('Orange');
        await interaction.editReply({ embeds: [embed], components: [] });
    }
}

async function syncOrRequestLink(client: Client, interaction: VerificationInteraction): Promise<void> {
    const discordUser = interaction.user;
    const embed = new EmbedBuilder().setColor('Green');
    const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('requestVerificationLink').setLabel('Check roles').setStyle(ButtonStyle.Primary)
    );
    if (interaction.guild) {
        const result = await assignGuildRoles(interaction.guild, discordUser.id, { kind: 'verify' });
        if (!result.success) {
            if (result.error === 'incomplete-profile') return sendVerificationLink(interaction);
            const retry =
                result.error === 'update-failed' || result.error === 'partial-update'
                    ? ' Ask an admin to check **Manage Roles** and move the Sir Goose role above it, then try again.'
                    : '';
            embed
                .setTitle('Couldn’t update your roles')
                .setColor('Orange')
                .setDescription(describeProblem(result) + retry);
            await interaction.editReply({ embeds: [embed], components: result.error === 'banned' ? [] : [actions] });
            return;
        }
        if (result.value.selection.kind === 'no-match') {
            embed
                .setTitle('No matching roles')
                .setColor('Blue')
                .setDescription(
                    'No roles matched your profile in this server. If you expected a role, ask a server admin to check the verification rules.'
                );
        } else if (result.value.desired.length) {
            embed.setTitle('Roles up to date').setDescription(`Your verification roles are ${roleMentions(result.value.desired)}.`);
        } else {
            embed.setTitle('You’re verified in this server!');
        }
    } else {
        const user = await UserModel.findOne({ discordId: discordUser.id }).lean();
        if (!verifiedProfile(user)) return sendVerificationLink(interaction);
        const checking = new EmbedBuilder()
            .setColor('Blue')
            .setTitle('Waterloo account linked')
            .setDescription('Checking your roles across servers…');
        await interaction.editReply({ embeds: [checking] });
        embed.setTitle('Waterloo account linked');
        try {
            const summary = await assignAllRoles(client, discordUser.id);
            if (summary.failed || summary.blocked) embed.setColor('Orange');
            embed.setDescription(memberSyncSummary(summary));
        } catch (error) {
            logger.error({ err: error }, 'Could not sync verification roles from a direct message');
            embed.setColor('Orange').setDescription('I couldn’t check your roles. Try `/verify` again in a few minutes.');
        }
    }
    actions.addComponents(
        new ButtonBuilder()
            .setCustomId('requestVerificationLink|reverify')
            .setLabel('Sign in with Waterloo')
            .setStyle(ButtonStyle.Secondary)
    );
    await interaction.editReply({ embeds: [embed], components: [actions] });
}

// Overlapping commands can otherwise deliver an already-replaced link last.
// Share only the current delivery. A later request should issue a fresh link.
const deliveries = new Map<string, { reply: ReturnType<typeof deliverLink>; pending: number }>();

async function deliverLink(interaction: VerificationInteraction, isReverify: boolean) {
    const url = await issueVerificationLink(interaction.user.id, interaction.guild?.id);
    const reply = verificationResponse(url, isReverify);
    if (!interaction.guild) {
        recordDelivery('direct');
        return reply;
    }

    try {
        await interaction.user.send(reply);
    } catch {
        recordDelivery('private_reply');
        return reply;
    }
    recordDelivery('dm');

    const embed = new EmbedBuilder()
        .setTitle('Verification link sent')
        .setColor('Blue')
        .setDescription('Open your direct messages from Sir Goose and select **Verify**.');
    return { embeds: [embed] };
}

async function sendVerificationLink(interaction: VerificationInteraction, isReverify = false) {
    const { user, guild } = interaction;
    if (!interaction.ephemeral) throw new Error('Expected a private verification reply');

    let delivery = deliveries.get(user.id);
    if (!delivery) {
        delivery = { reply: deliverLink(interaction, isReverify), pending: 0 };
        deliveries.set(user.id, delivery);
    }
    delivery.pending++;
    try {
        await interaction.editReply(await delivery.reply);
    } finally {
        delivery.pending--;
        if (delivery.pending === 0) deliveries.delete(user.id);
    }

    if (guild) {
        await Modlog.logUserAction(guild, user, `${user} requested a verification link.`, 'Blue').catch((error) =>
            logger.warn({ err: error }, 'Could not log verification request')
        );
    }
}
