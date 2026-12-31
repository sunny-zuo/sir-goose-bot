import { randomBytes } from 'node:crypto';
import type Client from '#src/Client';
import { assignAllRoles, type ServerRoleUpdate, type SyncProblem } from '#services/roleAssignmentService';
import { logger } from '#util/logger';

type RoleResult = {
    status: 'ready' | 'notice';
    title: string;
    message: string;
    server?: string;
    roles?: string[];
};

const noMatch: RoleResult = {
    status: 'notice',
    title: 'No matching roles',
    message: 'No roles matched your Waterloo profile. If you expected a role, ask a server admin to check the verification rules.',
};

const checkFailed: RoleResult = {
    status: 'notice',
    title: 'Couldn’t check your roles',
    message: 'Run /verify in your Discord server to try again. You’re already signed in.',
};

function serverResult(update: ServerRoleUpdate): RoleResult {
    if ('error' in update) return { ...failureMessage(update.error), server: update.name };
    if (!update.roles.length) return { ...noMatch, server: update.name };
    return {
        status: 'ready',
        title: 'You’re verified!',
        message: '',
        server: update.name,
        roles: update.roles,
    };
}

function failureMessage(error: SyncProblem['error']): RoleResult {
    switch (error) {
        case 'banned':
            return {
                status: 'notice',
                title: 'Roles are on hold',
                message: 'An active ban prevents role updates. Contact a server admin to appeal.',
            };
        case 'no-rules':
        case 'invalid-rules':
        case 'unmanageable-roles':
            return {
                status: 'notice',
                title: 'An admin needs to help',
                message: 'Ask a server admin to check the verification rules and role permissions. Then run /verify in that server.',
            };
        case 'partial-update':
        case 'update-failed':
            return {
                status: 'notice',
                title: error === 'partial-update' ? 'Only some roles changed' : 'Couldn’t update your roles',
                message:
                    'Run /verify in your server to try again. If it still doesn’t work, ask an admin to check Sir Goose’s role permissions.',
            };
        case 'disabled':
            return {
                status: 'notice',
                title: 'Verification is off',
                message: 'This server has turned off verification. Ask a server admin about getting access.',
            };
        case 'not-a-member':
            return {
                status: 'notice',
                title: 'Join the server first',
                message: 'Once you’ve joined the Discord server, run /verify there to check your roles.',
            };
        default:
            return checkFailed;
    }
}

// With no starting server the main message summarizes the whole list.
function directMessageResult(summary: Awaited<ReturnType<typeof assignAllRoles>>): RoleResult {
    if (summary.failed || summary.blocked) {
        if (!summary.affectedServers.length) return checkFailed;
        return { status: 'notice', title: 'Some roles need attention', message: 'Check the servers below to see what to do next.' };
    }
    const checked = summary.changed + summary.unchanged;
    if (!checked) {
        return {
            status: 'notice',
            title: 'No servers to update',
            message: 'When you join a server that uses Sir Goose, run /verify there to check your roles.',
        };
    }
    if (summary.noMatch === checked) return noMatch;
    return {
        status: 'ready',
        title: 'You’re verified!',
        message: summary.noMatch
            ? 'Some servers had no matching roles. Run /verify in a server to check your roles there.'
            : 'Your verification roles are up to date. You can return to Discord.',
    };
}

// These read-only results live in this bot process. A restart or expiry falls back
// to /verify. Store only what the student sees, never an identity or sign-in link.
type Receipt = {
    started: number;
    fromDM: boolean;
    main?: RoleResult;
    servers: RoleResult[];
    finished: boolean;
    missedServer: boolean;
};
const receipts = new Map<string, Receipt>();
const lifetime = 5 * 60 * 1000;

export function startRoleCheck(client: Client, discordId: string, requestedGuildId?: string): string {
    const key = randomBytes(32).toString('base64url');
    const receipt: Receipt = { started: Date.now(), fromDM: !requestedGuildId, servers: [], finished: false, missedServer: false };
    receipts.set(key, receipt);
    setTimeout(() => receipts.delete(key), lifetime).unref();

    // The redirect is immediate. Polls only read the receipt, never restart the check.
    assignAllRoles(client, discordId, {
        firstGuildId: requestedGuildId,
        onResult(guildId, update) {
            if (guildId === requestedGuildId) receipt.main = serverResult(update);
            else if (update.name) receipt.servers.push(serverResult(update));
            else if ('error' in update && update.error === 'lookup-failed') receipt.missedServer = true;
        },
    })
        .then((summary) => {
            receipt.main ??= requestedGuildId ? checkFailed : directMessageResult(summary);
            receipt.finished = true;
        })
        .catch((error: unknown) => {
            receipt.finished = true;
            receipt.missedServer = !!receipt.main;
            receipt.main ??= checkFailed;
            logger.error({ error: error instanceof Error ? error.name : 'Unknown error' }, 'Could not update roles after account linking');
        });
    return `/verified#${key}`;
}

const pending = {
    status: 'checking',
    title: 'Checking your roles…',
    message: 'You can return to Discord while Sir Goose checks your roles.',
};
const slow = {
    status: 'notice',
    title: 'This is taking a little longer',
    message: 'You can return to Discord now. If a role is still missing in a few minutes, run /verify in that server.',
};

export function readResult(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) return;
    const receipt = receipts.get(authorization.slice(7));
    if (!receipt) return;
    const elapsed = Date.now() - receipt.started;
    if (elapsed >= lifetime) return;

    const { main, servers, fromDM, finished, missedServer } = receipt;
    const checking = !finished && elapsed < 30_000;
    let note = '';
    if (!finished && main) {
        note = checking
            ? 'Checking your other servers…'
            : 'Other servers are taking longer. Refresh this page in a minute to see the latest results.';
    } else if (finished && missedServer && (main?.server || servers.length)) {
        note = 'Some servers couldn’t be checked. Run /verify in a server to try again.';
    }
    return { ...(main ?? (checking ? pending : slow)), servers, fromDM, checking, note };
}
