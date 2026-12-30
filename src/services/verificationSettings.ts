// Issuing a new link retires the previous one. Validate the same settings used
// by the web routes before changing any pending sign-in.
export function verificationSettings() {
    const { TENANT_ID, CLIENT_ID, CLIENT_SECRET, SERVER_URI } = process.env;
    if (!TENANT_ID?.trim() || !CLIENT_ID?.trim() || !CLIENT_SECRET?.trim() || !SERVER_URI) return null;

    const server = URL.parse(SERVER_URI);
    if (!server || server.username || server.password || !/^\/+$/u.test(server.pathname) || server.search || server.hash) return null;
    const localHttp = server.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname);
    if (server.protocol !== 'https:' && !localHttp) return null;

    return {
        origin: server.origin,
        endpoint: `https://login.microsoftonline.com/${TENANT_ID.trim()}/oauth2/v2.0`,
        clientSecret: CLIENT_SECRET,
        params: { client_id: CLIENT_ID.trim(), redirect_uri: `${server.origin}/authorize`, scope: 'offline_access user.read' },
    };
}

export type VerificationSettings = NonNullable<ReturnType<typeof verificationSettings>>;
