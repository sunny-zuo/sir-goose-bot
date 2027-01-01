import { MessageFlags, ButtonInteraction, EmbedBuilder, inlineCode } from 'discord.js';
import { ButtonInteractionHandler } from './buttonInteractionHandler';
import { Cooldown } from '#util/cooldown';
import { PRIVACY_POLICY_URL, SUPPORT_SERVER_URL } from '#util/constants';
import Client from '#src/Client';

const inboxGuide = 'https://uwaterloo.ca/microsoft-365/getting-started/accessing-your-microsoft-365-account';
const signInGuide =
    'https://uwaterloo.atlassian.net/wiki/spaces/ISTKB/pages/269156662/AADSTS50107%2BRequested%2BFederation%2BRealm%2BObject%2BError';

export class VerificationLearnMore implements ButtonInteractionHandler {
    readonly client: Client;
    readonly customId = 'verificationLearnMore';
    readonly cooldown: Cooldown;

    constructor(client: Client) {
        this.client = client;
        this.cooldown = new Cooldown(60, 3);
    }

    async execute(interaction: ButtonInteraction, topic?: string): Promise<void> {
        if (topic === 'verify' || topic === 'reverify') {
            const help = new EmbedBuilder()
                .setTitle('Trouble signing in?')
                .setColor('Blue')
                .setDescription(
                    [
                        `**New to Waterloo?** Wait until you can open your [Waterloo inbox](${inboxGuide}), then run ${inlineCode('/' + topic)} again.`,
                        `Seeing \`AADSTS50107\`? [Waterloo’s guide](${signInGuide}) explains what to try.`,
                        `**Still stuck?** [Join the support server](${SUPPORT_SERVER_URL}) and share just the error code and when it happened. Keep your verification link private.`,
                    ].join('\n\n')
                );
            await interaction.reply({ embeds: [help], flags: MessageFlags.Ephemeral });
            return;
        }

        const embed = new EmbedBuilder().setTitle('Verification FAQ').setColor('Blue').setTimestamp();

        embed.addFields([
            {
                name: 'What is verification?',
                value: "Verification is a feature used by servers to confirm that users are UWaterloo students, for enhanced safety and privacy. Upon successful verification, you'll be automatically assigned roles configured by the server admins.",
            },
            {
                name: 'How do I verify?',
                value: `You can verify by pressing the verify button and logging in with your UWaterloo account. You'll need to grant the bot permission to read your UW Office 365 profile, which includes your name, email, faculty and year.

                Once you've verified with Sir Goose, you'll be automatically verified on all servers using Sir Goose for verification!`,
            },
            {
                name: 'What is my data used for?',
                value: `Your data will be used to assign roles configured by server admins, prevent ban circumvention, and assist in misconduct investigations when there is clear evidence of wrongdoing. For more details, see our [Privacy Policy](${PRIVACY_POLICY_URL}).`,
            },
            {
                name: 'Does Sir Goose get access to my password?',
                value: 'No. Authentication uses [OAuth 2.0](https://oauth.net/2/), an industry-standard protocol for authorization. Logging in will authorize the bot to read your profile info without sharing your password with the bot.',
            },
            {
                name: 'Who has access to my data?',
                value: `Only the bot developer has access to your data. Server owners do not have access, and your data will not be used for any purposes other than what is described without your consent. For more details, see our [Privacy Policy](${PRIVACY_POLICY_URL}).`,
            },
            {
                name: "What if I'm not a UWaterloo student?",
                value: 'Unfortunately, non-UW students will be unable to verify with Sir Goose. If verification is required on a server you joined, message a server admin about alternate verification methods.',
            },
        ]);

        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
}
