# Sir Goose

For roadmap work, start with `plans/README.md` if present. Local plans are gitignored.

## Implementation and review

- **Define the intended change** and what must keep working. Test both the reply and the actual outcome, including partial failures.
- **Keep each decision in one module.** Prefer one policy across servers. Look for branches, flags or state you can remove before adding an abstraction.
- **Judge races by impact.** For rare, low-impact conflicts like a stale list, use a simple recheck or defer the fix. Address incorrect access, privacy leaks and data loss even when rare.
- **Review the full diff** before handoff. Keep related code, tests and docs together. Explain each blocker’s impact and proposed fix. Separate optional follow-ups.

## User experience

- Write for members and admins without a technical background. Avoid jargon. Use familiar Discord terms like “server” for `guild`.
- Walk through the common task. Cut unnecessary steps, label buttons by what they do and preview consequential changes like role removals.
- On failure, say what worked and how to recover. For example, “Your account is linked, but I couldn’t update your roles. Run `/verify` in this server to try again.”

## Local checks

- Use Node from `.nvmrc` and `npm ci`. See [development checks](README.md#development-checks) for Windows, MongoDB, focused tests and dependency updates.
- Run `npm run check` for code changes. `npm run check:client` builds and loads the client without logging in. `npm start` connects to real services.

## Discord changes

- Register commands, persistent buttons, modals and events in their `index.ts`. Test the entry point and serialize builders with `.toJSON()`.
- Preserve posted buttons’ `customId` format and test an existing message. Flag public command changes that require the owner to run `/deploy global`.
- Scope private confirmations to the requester and message. Recheck permissions and proposed changes before writing. Test cancellation and stale previews.

## Verification

For identity, imports, overrides or role sync, read the [verification guide](docs/verification-roles.md#for-contributors). Keep decisions pure in `src/verification/`. Previews and writes share the planner through `src/services/roleAssignmentService.ts`. Use synthetic profiles and roster data in tests.
