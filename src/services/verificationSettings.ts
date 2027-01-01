import { AdminConfigCache } from '#util/adminConfigCache';

export const VERIFICATION_APP_KEY = 'verification-app';
export const DEFAULT_VERIFICATION_MODE = 'primary';
export type VerificationApp = 'primary' | 'fallback';

export function verificationMode() {
    return AdminConfigCache.getConfig(VERIFICATION_APP_KEY, DEFAULT_VERIFICATION_MODE);
}

export function cachedSignInMode() {
    const cached = AdminConfigCache.peekConfig(VERIFICATION_APP_KEY);
    if (cached === undefined) return 'unknown';
    const mode = cached ?? DEFAULT_VERIFICATION_MODE;
    return verificationModeStatus(mode).error ? 'invalid' : mode;
}

export function verificationModeStatus(mode: string) {
    if (mode !== 'primary' && mode !== 'owner' && mode !== 'fallback') {
        return { error: 'Use `primary` for Waterloo, `owner` to try the backup yourself, or `fallback` to use it for everyone.' };
    }
    if (mode === 'owner' && !process.env.OWNER_ID?.trim()) return { error: 'Set OWNER_ID before testing the backup app.' };
    const apps: VerificationApp[] = mode === 'owner' ? ['primary', 'fallback'] : [mode];
    for (const app of apps) {
        const { error } = verificationSettings(app);
        if (error) return { error };
    }

    const descriptions = {
        owner: 'Only you use the backup app. Everyone else uses Waterloo. Run `/reverify` to try it.',
        fallback: 'Everyone uses the backup app.',
        primary: 'Everyone uses the Waterloo app.',
    };
    return { description: descriptions[mode] };
}

export function settingsForUser(mode: string, discordId?: string) {
    if (mode === 'owner') return verificationSettings(discordId && discordId === process.env.OWNER_ID ? 'fallback' : 'primary').settings;
    return mode === 'primary' || mode === 'fallback' ? verificationSettings(mode).settings : null;
}

// An in-flight callback belongs to the exact client that started it, even after
// an owner switch. Attempts created before the rollout used the primary app.
export function settingsForAttempt(clientId: string | undefined) {
    const primary = verificationSettings('primary').settings;
    if (clientId === undefined || clientId === primary?.params.client_id) return primary;
    const fallback = verificationSettings('fallback').settings;
    return clientId === fallback?.params.client_id ? fallback : null;
}

function invalidSettings(error: string) {
    return { settings: null, error };
}

function verificationSettings(app: VerificationApp) {
    const idKey = app === 'primary' ? 'CLIENT_ID' : 'FALLBACK_CLIENT_ID';
    const secretKey = app === 'primary' ? 'CLIENT_SECRET' : 'FALLBACK_CLIENT_SECRET';
    const tenant = process.env.TENANT_ID?.trim();
    const clientId = process.env[idKey]?.trim();
    const clientSecret = process.env[secretKey];
    const serverUri = process.env.SERVER_URI;
    if (!tenant || !clientId || !clientSecret?.trim() || !serverUri?.trim()) {
        const missing = ['TENANT_ID', 'SERVER_URI', idKey, secretKey].filter((key) => !process.env[key]?.trim());
        return invalidSettings(`Set ${new Intl.ListFormat('en').format(missing)} in the bot’s environment.`);
    }

    // Both apps must sign in through Waterloo's tenant, never a shared Microsoft authority.
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(tenant) || /^(common|organizations|consumers)$/i.test(tenant)) {
        return invalidSettings('Set TENANT_ID to Waterloo’s tenant ID or domain.');
    }
    if (app === 'fallback' && clientId.toLowerCase() === process.env.CLIENT_ID?.trim().toLowerCase()) {
        return invalidSettings('FALLBACK_CLIENT_ID must differ from CLIENT_ID.');
    }

    const server = URL.parse(serverUri);
    if (!server || server.username || server.password || !/^\/+$/u.test(server.pathname) || server.search || server.hash) {
        return invalidSettings('Set SERVER_URI to the bot’s base URL, such as https://example.com.');
    }
    const localHttp = server.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname);
    if (server.protocol !== 'https:' && !localHttp) return invalidSettings('Use HTTPS for SERVER_URI outside local development.');

    return {
        error: null,
        settings: {
            app,
            origin: server.origin,
            endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`,
            clientSecret,
            params: { client_id: clientId, redirect_uri: `${server.origin}/authorize`, scope: 'offline_access user.read' },
        },
    };
}

export type VerificationSettings = NonNullable<ReturnType<typeof settingsForUser>>;
