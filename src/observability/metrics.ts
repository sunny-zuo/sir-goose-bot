import { Counter, Gauge, Registry } from '@prometheus-io/client';
import type { VerificationApp } from '#services/verificationSettings';

// Only explicit, bounded series belong on the hosted endpoint. The default
// registry and third-party metrics are never exposed.
export const registry = new Registry(Registry.PROMETHEUS_CONTENT_TYPE);

export function gauge<L extends string>(name: string, help: string, ...labelNames: L[]) {
    return new Gauge({ name: 'sir_goose_' + name, help, labelNames, registers: [registry] });
}

function counter<L extends string>(name: string, help: string, ...labelNames: L[]) {
    return new Counter({ name: 'sir_goose_' + name, help, labelNames, registers: [registry] });
}

// Prime expected counters so the first observed event is visible even on a quiet bot.
function events<const T extends string>(name: string, help: string, label: string, values: readonly T[]) {
    const metric = counter(name, help, label);
    for (const value of values) metric.inc({ [label]: value }, 0);
    return (value: T) => metric.inc({ [label]: value });
}

export const recordEntry = events('verification_entry_total', 'Verification link and callback entry events.', 'event', [
    'link_issued',
    'request_failed',
    'invalid_link',
    'invalid_state',
    'configuration',
    'start_failed',
    'claim_failed',
]);
export const recordDelivery = events('verification_link_routes_total', 'Delivery path selected for each verification link.', 'route', [
    'dm',
    'private_reply',
    'direct',
]);
export const recordCommandError = events('command_errors_total', 'Unhandled command execution errors.', 'kind', [
    'slash',
    'menu',
    'message',
]);

const apps = ['primary', 'fallback'] as const;
export type Issuer = VerificationApp | 'unknown';
export const recordRedirect = events('sign_in_redirects_total', 'Redirects to Microsoft.', 'issuer', apps);
export const recordCallback = events('sign_in_callbacks_total', 'Microsoft callbacks with a claimed state.', 'issuer', [
    ...apps,
    'unknown',
]);
export const recordPostLink = events('post_link_checks_total', 'Server checks after linking.', 'result', [
    'complete',
    'failures',
    'interrupted',
]);

const earlyResults = ['cancelled', 'interrupted', 'configuration', 'provider_error'] as const;
const signInResults = [
    'linked',
    ...earlyResults,
    'invalid_client',
    'invalid_grant',
    'token_failed',
    'graph_failed',
    'incomplete',
    'stale',
    'save_failed',
    'unexpected',
] as const;
export type SignInResult = (typeof signInResults)[number];
const signIns = counter('sign_in_results_total', 'Outcome of each claimed callback.', 'issuer', 'result');
const profiles = events('profiles_saved_total', 'New links and refreshed Discord accounts.', 'kind', ['new', 'refresh']);
const lastLinked = gauge('last_linked_timestamp_seconds', 'Last successful profile save.', 'issuer');
const lastRejected = gauge('last_invalid_client_timestamp_seconds', 'Last rejected Microsoft client credentials.', 'issuer');

// A removed client can only produce outcomes before the token exchange.
for (const result of earlyResults) signIns.inc({ issuer: 'unknown', result }, 0);
for (const issuer of apps) {
    for (const result of signInResults) signIns.inc({ issuer, result }, 0);
    lastLinked.set({ issuer }, 0);
    lastRejected.set({ issuer }, 0);
}

export function recordSignIn(issuer: Issuer, result: SignInResult, previouslyVerified: boolean) {
    signIns.inc({ issuer, result });
    if (result === 'linked') {
        lastLinked.setToCurrentTime({ issuer });
        profiles(previouslyVerified ? 'refresh' : 'new');
    }
    if (result === 'invalid_client') lastRejected.setToCurrentTime({ issuer });
}

export const recordRoleChange = events('role_changes_total', 'Successful individual verification role writes.', 'action', [
    'add',
    'remove',
]);
const sources = ['bulk', 'other'] as const;
const assignments = counter('role_assignments_total', 'Member updates after lookup retries. Excludes previews.', 'source', 'result');
const noMatch = events('role_no_match_total', 'Completed updates with no matching rule.', 'source', sources);
const assignmentResults = ['changed', 'unchanged', 'skipped', 'blocked', 'partial', 'failed'] as const;
for (const source of sources) {
    for (const result of assignmentResults) assignments.inc({ source, result }, 0);
}

export function recordAssignment(source: (typeof sources)[number], result: (typeof assignmentResults)[number], unmatched: boolean) {
    assignments.inc({ source, result });
    if (unmatched) noMatch(source);
}

const actions = ['preview', 'sync', 'retry'] as const;
const outcomes = ['complete', 'with_failures', 'cancelled', 'settings-changed', 'interrupted'] as const;
const bulkRuns = counter('bulk_runs_total', 'Completed or stopped bulk operations.', 'action', 'result');
const inProgress = gauge('bulk_in_progress', 'Currently running bulk operations.', 'action');
const duration = gauge('bulk_last_duration_seconds', 'Duration of the last bulk operation.', 'action');
for (const action of actions) {
    inProgress.set({ action }, 0);
    for (const result of outcomes) bulkRuns.inc({ action, result }, 0);
}

export function startBulkRun(action: (typeof actions)[number]) {
    inProgress.inc({ action });
    const start = performance.now();
    return (result: (typeof outcomes)[number]) => {
        const seconds = (performance.now() - start) / 1000;
        inProgress.dec({ action });
        duration.set({ action }, seconds);
        bulkRuns.inc({ action, result });
        return Math.round(seconds * 1000);
    };
}
