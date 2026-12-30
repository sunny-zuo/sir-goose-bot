import express from 'express';
import axios from 'axios';
import path from 'path';
import { AES, enc } from 'crypto-js';
import { URLSearchParams } from 'url';
import UserModel, { User } from '#models/user.model';
import { verifiedProfile } from '#services/verificationIdentity';
import { assignAllRoles } from '#services/roleAssignmentService';

const router = express.Router();

router.get('/', (req, res) => {
    res.sendFile(path.join(process.cwd(), 'src', 'web', 'public', 'index.html'));
});

router.get('/authorize', authorize);

export async function authorize(req: express.Request, res: express.Response) {
    const { code, state } = req.query;

    if (!code || !state || typeof state !== 'string' || typeof code !== 'string') {
        res.send('Error: The link you followed appears to be malformed. Try verifying again.');
        return;
    }
    if (!process.env.AES_PASSPHRASE || !process.env.CLIENT_ID || !process.env.CLIENT_SECRET || !process.env.SERVER_URI) {
        res.send(
            `The bot configuration was not setup correctly. Please notify the support server (https://discord.gg/KHByMmrrw2) so that it can be fixed.`
        );
        return;
    }

    let decodedUID: string;
    try {
        decodedUID = AES.decrypt(state.replace(/_/g, '/').replace(/-/g, '+'), process.env.AES_PASSPHRASE).toString(enc.Utf8);

        if (!decodedUID.endsWith('-sebot')) throw new Error('Malformed verification link');
    } catch (e) {
        res.send('Error: The link you followed appears to be malformed. Try verifying again.');
        return;
    }

    const discordId = decodedUID.replace('-sebot', '');

    const getTokenParams = new URLSearchParams();
    getTokenParams.append('client_id', process.env.CLIENT_ID);
    getTokenParams.append('scope', 'user.read offline_access');
    getTokenParams.append('redirect_uri', `${process.env.SERVER_URI}/authorize`);
    getTokenParams.append('grant_type', 'authorization_code');
    getTokenParams.append('client_secret', process.env.CLIENT_SECRET);
    getTokenParams.append('code', code);

    try {
        const getTokenRes = await axios.post(
            `https://login.microsoftonline.com/${process.env.TENANT_ID}/oauth2/v2.0/token`,
            getTokenParams
        );

        const { access_token, refresh_token } = getTokenRes.data;

        const userDataReq = await axios.get(
            `https://graph.microsoft.com/v1.0/me?$select=department,createdDateTime,userPrincipalName,givenName,surname`,
            {
                headers: {
                    Authorization: `Bearer ${access_token}`,
                },
            }
        );

        const { userPrincipalName, givenName, surname, department, createdDateTime } = userDataReq.data ?? {};
        const profile: User = {
            discordId,
            verified: true,
            verifiedAt: new Date(),
            uwid:
                typeof userPrincipalName === 'string' && /^[^@\s]+@[^@\s]+$/.test(userPrincipalName)
                    ? userPrincipalName.replace(/@uwaterloo\.ca$/i, '')
                    : undefined,
            department: typeof department === 'string' ? department.trim() : undefined,
            o365CreatedDate: typeof createdDateTime === 'string' ? new Date(createdDateTime) : undefined,
        };
        if (!verifiedProfile(profile)) {
            res.send(
                'Microsoft returned an incomplete Waterloo profile. Your account link and roles are unchanged. Try again later or contact support.'
            );
            return;
        }

        // A new linked account must not inherit the previous account's names or token.
        const optional = { givenName, surname, refreshToken: refresh_token };
        const unset: Record<string, 1> = {};
        for (const key of ['givenName', 'surname', 'refreshToken'] as const) {
            const value = optional[key];
            if (typeof value === 'string' && value.trim()) profile[key] = value;
            else unset[key] = 1;
        }
        await UserModel.updateOne({ discordId }, { $set: profile, $unset: unset }, { upsert: true });
    } catch (e: unknown) {
        if (axios.isAxiosError(e)) {
            req.log.warn(
                `Axios Error: Graph API responded with status code ${e.response?.status} and error object ${JSON.stringify(
                    e.response?.data
                )} for user ${discordId}.`
            );
        } else if (e instanceof Error) {
            req.log.error(e, e.message);
        }

        res.send(
            `We ran into an error verifying your account. Please try again later or join the support server for help: https://discord.gg/KHByMmrrw2`
        );
        return;
    }

    // A saved profile completes sign-in. Discord can take much longer than the browser request.
    res.send("You've been verified successfully! You can close this window and return to Discord.");
    try {
        await assignAllRoles(req.client, discordId);
    } catch (error) {
        req.log.error(error, 'Could not synchronize roles after account linking');
    }
}

export default router;
