import { SUPPORT_SERVER_URL } from '#util/constants';

const tryAgain = 'Return to Discord and select Verify again. Your account and roles haven’t changed.';
const retryLater = 'In a few minutes, return to Discord and select Verify again.';

const pages = {
    result: {
        title: 'Check your roles in Discord',
        message: 'Run /verify in your server to check your roles or get a new sign-in link.',
    },
    invalidLink: {
        title: 'This link is no longer valid',
        message:
            'This link expired, was already used or was replaced. Run /verify in Discord to check your roles or get a new link. Use /reverify to sign in again.',
    },
    configuration: {
        title: 'Verification is unavailable',
        message: 'Sir Goose needs help with its sign-in settings. Please let the support team know.',
    },
    cancelled: { title: 'Sign-in cancelled', message: tryAgain },
    interrupted: { title: 'Sign-in interrupted', message: tryAgain },
    microsoftUnavailable: { title: 'Microsoft sign-in is temporarily unavailable', message: retryLater },
    microsoftError: { title: 'Microsoft couldn’t sign you in', message: retryLater },
    incomplete: {
        title: 'We couldn’t verify your profile',
        message:
            'Microsoft returned an incomplete Waterloo profile. Your account and roles haven’t changed. Try again with your Waterloo account or contact support.',
    },
    unavailable: { title: 'Verification is temporarily unavailable', message: retryLater },
};

// Only fixed copy is rendered here. The result page inserts Discord names as text.
export function verificationPage(page: keyof typeof pages) {
    const { title, message } = pages[page];
    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>${title} · Sir Goose</title>
    <link rel="icon" href="/assets/goose.png">
    <link rel="stylesheet" href="/verification-assets/verification.css">
    ${page === 'result' ? '<script defer src="/verification-assets/result.js"></script>' : ''}
</head>
<body>
    <header>
        <div class="bar">
            <img src="/assets/goose.png" alt="" width="50" height="50">
            Sir Goose
            <a href="${SUPPORT_SERVER_URL}">Get help<span aria-hidden="true"> ↗</span></a>
        </div>
    </header>
    <main>
        <article>
            <div id="result" aria-live="polite" aria-atomic="true">
                <div class="label">
                    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="currentColor">
                        <circle cx="10" cy="10" r="9"/>
                        <path d="m5.8 10.1 2.8 2.8 5.8-6" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                    <span></span>
                </div>
                <h1>${title}</h1>
                <p><bdi></bdi><span>${message}</span></p>
                <ul aria-label="Your verification roles"></ul>
            </div>
            <a class="action" href="https://discord.com/app">
                Return to Discord
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M4 12h16m-7-7 7 7-7 7"/>
                </svg>
            </a>
            <details hidden>
                <summary><span></span><small></small></summary>
                <div id="servers"></div>
            </details>
            <p id="progress" role="status"></p>
        </article>
    </main>
</body>
</html>`;
}
