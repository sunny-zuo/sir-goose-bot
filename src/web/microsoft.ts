import type { User } from '#models/user.model';
import type { VerificationSettings } from '#services/verificationSettings';
import { verifiedProfile } from '#services/verificationIdentity';
import { fetchJson, fetchResponse } from '#util/fetchJson';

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

// This is the only provider error body we inspect. Never keep Microsoft’s
// description, request identifiers or an unrecognized error value.
async function tokenRejection(response: Response): Promise<'invalid_client' | 'invalid_grant' | 'token_failed'> {
    if (response.status !== 400 && response.status !== 401) {
        await response.body?.cancel();
        return 'token_failed';
    }
    if (!response.body) return 'token_failed';
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > 8192) return 'token_failed';
        chunks.push(chunk);
    }
    const { error } = JSON.parse(Buffer.concat(chunks).toString());
    if (error === 'invalid_client' || error === 'invalid_grant') return error;
    return 'token_failed';
}

async function exchangeCode(settings: VerificationSettings, code: string, verifier: string) {
    const response = await fetchResponse(`${settings.endpoint}/token`, {
        method: 'POST',
        body: new URLSearchParams({
            ...settings.params,
            grant_type: 'authorization_code',
            client_secret: settings.clientSecret,
            code,
            code_verifier: verifier,
        }),
    });
    if (!response.ok) return tokenRejection(response);
    const token = (await response.json()) as MicrosoftToken | null;
    if (typeof token?.access_token !== 'string' || !token.access_token) return 'token_failed' as const;
    return token;
}

export async function microsoftProfile(settings: VerificationSettings, code: string, attempt: { discordId: string; verifier: string }) {
    const token = await exchangeCode(settings, code, attempt.verifier).catch(() => 'token_failed' as const);
    if (typeof token === 'string') return token;
    const { access_token, refresh_token } = token;

    const graph = await fetchJson<MicrosoftProfile>(
        'https://graph.microsoft.com/v1.0/me?$select=department,createdDateTime,userPrincipalName,givenName,surname',
        { headers: { Authorization: `Bearer ${access_token}` } }
    ).catch(() => null);
    if (!graph) return 'graph_failed';
    const { userPrincipalName, department, createdDateTime, givenName, surname } = graph;
    const profile: User = {
        discordId: attempt.discordId,
        verified: true,
        verifiedAt: new Date(),
        uwid: typeof userPrincipalName === 'string' ? /^([^@\s]+)@uwaterloo\.ca$/i.exec(userPrincipalName)?.[1] : undefined,
        department: typeof department === 'string' ? department.trim() : undefined,
        o365CreatedDate: typeof createdDateTime === 'string' ? new Date(createdDateTime) : undefined,
    };
    if (!verifiedProfile(profile)) return 'incomplete';

    if (typeof givenName === 'string' && givenName.trim()) profile.givenName = givenName;
    if (typeof surname === 'string' && surname.trim()) profile.surname = surname;
    if (typeof refresh_token === 'string' && refresh_token.trim()) {
        profile.refreshToken = refresh_token;
        profile.refreshTokenClientId = settings.params.client_id;
    }
    return profile;
}
