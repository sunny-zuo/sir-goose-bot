import { AdminConfigCache } from '#util/adminConfigCache';

export const VERIFICATION_APP_KEY = 'verification-app';

export function verificationMode() {
    return AdminConfigCache.getConfig(VERIFICATION_APP_KEY, 'primary');
}

export function verificationModeStatus(mode: string) {
    if (mode !== 'primary' && mode !== 'owner' && mode !== 'fallback') {
        return { error: 'Use `primary` for Waterloo, `owner` to try the backup yourself, or `fallback` to use it for everyone.' };
    }
    if (mode === 'owner' && !process.env.OWNER_ID?.trim()) return { error: 'Set OWNER_ID before testing the backup app.' };
    if (mode !== 'fallback' && !verificationSettings('primary')) {
        return { error: 'Check TENANT_ID, SERVER_URI, CLIENT_ID and CLIENT_SECRET for the Waterloo app.' };
    }
    if (mode !== 'primary' && !verificationSettings('fallback')) {
        return {
            error: 'Check TENANT_ID, SERVER_URI, FALLBACK_CLIENT_ID and FALLBACK_CLIENT_SECRET. The two apps need different client IDs.',
        };
    }
    const descriptions = {
        owner: 'Only you will use the backup app. Run `/reverify` to try it with your account.',
        fallback: 'Everyone will use the backup app for new sign-ins.',
        primary: 'Everyone will use the Waterloo app for new sign-ins.',
    };
    return { description: descriptions[mode] };
}

export function settingsForUser(mode: string, discordId?: string) {
    if (mode === 'owner') return verificationSettings(discordId && discordId === process.env.OWNER_ID ? 'fallback' : 'primary');
    return mode === 'primary' || mode === 'fallback' ? verificationSettings(mode) : null;
}

// An in-flight callback belongs to the exact client that started it, even after
// an owner switch. Attempts created before the rollout used the primary app.
export function settingsForAttempt(clientId: string | undefined) {
    const primary = verificationSettings('primary');
    if (clientId === undefined || clientId === primary?.params.client_id) return primary;
    const fallback = verificationSettings('fallback');
    return clientId === fallback?.params.client_id ? fallback : null;
}

function verificationSettings(app: 'primary' | 'fallback') {
    const { TENANT_ID, CLIENT_ID, CLIENT_SECRET, FALLBACK_CLIENT_ID, FALLBACK_CLIENT_SECRET, SERVER_URI } = process.env;
    const tenant = TENANT_ID?.trim();
    const clientId = (app === 'primary' ? CLIENT_ID : FALLBACK_CLIENT_ID)?.trim();
    const clientSecret = app === 'primary' ? CLIENT_SECRET : FALLBACK_CLIENT_SECRET;
    if (!tenant || !clientId || !clientSecret?.trim() || !SERVER_URI) return null;

    // The backup registration is multitenant. Both apps must sign in through
    // Waterloo's tenant, never a shared Microsoft authority.
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(tenant) || /^(common|organizations|consumers)$/i.test(tenant)) return null;
    if (app === 'fallback' && clientId.toLowerCase() === CLIENT_ID?.trim().toLowerCase()) return null;

    const server = URL.parse(SERVER_URI);
    if (!server || server.username || server.password || !/^\/+$/u.test(server.pathname) || server.search || server.hash) return null;
    const localHttp = server.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname);
    if (server.protocol !== 'https:' && !localHttp) return null;

    return {
        origin: server.origin,
        endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`,
        clientSecret,
        params: { client_id: clientId, redirect_uri: `${server.origin}/authorize`, scope: 'offline_access user.read' },
    };
}

export type VerificationSettings = NonNullable<ReturnType<typeof verificationSettings>>;
