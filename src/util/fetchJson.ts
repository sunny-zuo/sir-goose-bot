export function fetchResponse(url: string, options: RequestInit = {}) {
    return fetch(url, {
        ...options,
        redirect: 'error',
        signal: options.signal ?? AbortSignal.timeout(15_000),
    });
}

export async function fetchJson<T>(url: string, options: RequestInit = {}): Promise<T> {
    const response = await fetchResponse(url, options);
    // Provider responses can contain credentials or personal information.
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Request to ${new URL(url).hostname} returned HTTP ${response.status}`);
    }
    return (await response.json()) as T;
}
