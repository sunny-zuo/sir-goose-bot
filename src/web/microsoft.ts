import type { User } from '#models/user.model';
import type { VerificationSettings } from '#services/verificationSettings';
import { verifiedProfile } from '#services/verificationIdentity';
import { fetchJson } from '#util/fetchJson';

type MicrosoftToken = { access_token?: string; refresh_token?: string };
type MicrosoftProfile = Partial<Record<'userPrincipalName' | 'givenName' | 'surname' | 'department' | 'createdDateTime', string>>;

export function microsoftSignInUrl(settings: VerificationSettings, attempt: { state: string; challenge: string }): string {
    const url = new URL(`${settings.endpoint}/authorize`);
    url.search = new URLSearchParams({
        ...settings.params,
        response_type: 'code',
        response_mode: 'query',
        state: attempt.state,
        code_challenge_method: 'S256',
        code_challenge: attempt.challenge,
    }).toString();
    return url.href;
}

export async function microsoftProfile(
    settings: VerificationSettings,
    code: string,
    attempt: { discordId: string; verifier: string }
): Promise<User | null> {
    const { access_token, refresh_token } = await fetchJson<MicrosoftToken>(`${settings.endpoint}/token`, {
        method: 'POST',
        body: new URLSearchParams({
            ...settings.params,
            grant_type: 'authorization_code',
            client_secret: settings.clientSecret,
            code,
            code_verifier: attempt.verifier,
        }),
    });
    if (typeof access_token !== 'string' || !access_token) throw new Error('Microsoft returned no access token');

    const { userPrincipalName, department, createdDateTime, givenName, surname } = await fetchJson<MicrosoftProfile>(
        'https://graph.microsoft.com/v1.0/me?$select=department,createdDateTime,userPrincipalName,givenName,surname',
        { headers: { Authorization: `Bearer ${access_token}` } }
    );
    const profile: User = {
        discordId: attempt.discordId,
        verified: true,
        verifiedAt: new Date(),
        uwid:
            typeof userPrincipalName === 'string' && /^[^@\s]+@[^@\s]+$/.test(userPrincipalName)
                ? userPrincipalName.replace(/@uwaterloo\.ca$/i, '')
                : undefined,
        department: typeof department === 'string' ? department.trim() : undefined,
        o365CreatedDate: typeof createdDateTime === 'string' ? new Date(createdDateTime) : undefined,
    };
    if (!verifiedProfile(profile)) return null;

    if (typeof givenName === 'string' && givenName.trim()) profile.givenName = givenName;
    if (typeof surname === 'string' && surname.trim()) profile.surname = surname;
    if (typeof refresh_token === 'string' && refresh_token.trim()) profile.refreshToken = refresh_token;
    return profile;
}
