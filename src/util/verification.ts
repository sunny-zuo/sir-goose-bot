import { AES } from 'crypto-js';
import {
    ButtonInteraction,
    InteractionReplyOptions,
    ActionRowBuilder,
    ButtonBuilder,
    EmbedBuilder,
    MessageReplyOptions,
    User,
    ButtonStyle,
    inlineCode,
    ChatInputCommandInteraction,
} from 'discord.js';
import UserModel from '#models/user.model';
import Client from '#src/Client';
import { assignAllRoles, assignGuildRoles } from '#services/roleAssignmentService';
import { verifiedProfile } from '#services/verificationIdentity';
import { describeProblem, memberSyncSummary, roleMentions } from './roleMessages';
import { Modlog } from './modlog';
import { logger } from '#util/logger';

export function getVerificationResponse(user: User, isReverify = false): InteractionReplyOptions & MessageReplyOptions {
    if (!process.env.AES_PASSPHRASE || !process.env.SERVER_URI) {
        throw new Error('Verification URL settings are unset');
    }

    const encodedUserId = AES.encrypt(`${user.id}-sebot`, process.env.AES_PASSPHRASE).toString().replace(/\//g, '_').replace(/\+/g, '-');
    const button = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setLabel('Verify').setStyle(ButtonStyle.Link).setURL(`${process.env.SERVER_URI}/verify/${encodedUserId}`),
        new ButtonBuilder().setCustomId('verificationLearnMore').setLabel('Learn More').setStyle(ButtonStyle.Secondary)
    );

    const embed = new EmbedBuilder()
        .setTitle('Verification Link')
        .setColor('Blue')
        .setDescription(
            `Click the button below and login with your UWaterloo account to ${isReverify ? 'reverify' : 'verify'}.
                        
                Authorization allows us to read your profile information to confirm that you are/were a UW student, and you can revoke this permission at any time.
                If you run into issues, message the server admins or [join the support server](https://discord.gg/KHByMmrrw2) for help!`
        );

    return { embeds: [embed], components: [button] };
}

export async function sendVerificationReplies(client: Client, interaction: ChatInputCommandInteraction | ButtonInteraction): Promise<void> {
    const discordUser = interaction.user;
    const embed = new EmbedBuilder().setColor('Green').setTimestamp();
    if (interaction.guild) {
        const result = await assignGuildRoles(interaction.guild, discordUser.id, { kind: 'verify' });
        if (!result.success) {
            if (result.error === 'incomplete-profile') return sendVerificationLink(interaction);
            const retry =
                result.error === 'update-failed' || result.error === 'partial-update'
                    ? ' Ask an admin to check **Manage Roles** and move the Sir Goose role above it, then try again.'
                    : '';
            embed
                .setTitle('Could not sync roles')
                .setColor('Orange')
                .setDescription(describeProblem(result) + retry);
        } else if (!result.value.desired.length) {
            embed
                .setTitle('No matching roles')
                .setColor('Blue')
                .setDescription(
                    'No verification rule in this server matches your profile. Ask a server admin if you expected to receive a role.'
                );
        } else {
            embed.setTitle('Roles up to date').setDescription(`Your verification roles are ${roleMentions(result.value.desired)}.`);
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
            logger.error(error, 'Could not sync verification roles from a direct message');
            embed.setColor('Orange').setDescription('I couldn’t check your roles. Try `/verify` again in a few minutes.');
        }
    }
    await interaction.editReply({ embeds: [embed] });
}

export async function sendVerificationLink(interaction: ChatInputCommandInteraction | ButtonInteraction, isReverify = false) {
    const discordUser = interaction.user;
    const verifyReply = getVerificationResponse(discordUser, isReverify);
    await UserModel.updateOne(
        { discordId: discordUser.id },
        {
            $set: { verifyRequestedAt: new Date(), verifyRequestedServerId: interaction.guild?.id ?? '-1' },
            $setOnInsert: { verified: false },
        },
        { upsert: true }
    );

    if (!interaction.guild) {
        await interaction.editReply(verifyReply);
        return;
    }
    try {
        await discordUser.send(verifyReply);
    } catch {
        const embed = new EmbedBuilder()
            .setTitle('Unable to send verification link')
            .setColor('Red')
            .setDescription(`Please DM me with ${inlineCode(isReverify ? '/reverify' : '/verify')} to request a link.`);
        await interaction.editReply({ embeds: [embed] });
        return;
    }
    const embed = new EmbedBuilder()
        .setTitle('Verification link sent')
        .setColor('Blue')
        .setDescription("I've sent you a verification link. Please check your DMs!");
    await interaction.editReply({ embeds: [embed] });
    await Modlog.logUserAction(interaction.guild, discordUser, `${discordUser} requested a verification link.`, 'Blue').catch((error) =>
        logger.warn(error, 'Could not log verification request')
    );
}
