# Sir Goose

For roadmap work, start with `plans/README.md` if present. Local plans are gitignored.

## Local checks

- Match `node --version` to `.nvmrc`. Use `npm ci` for a fresh checkout. See [development checks](README.md#development-checks) for Windows, MongoDB and dependency updates.
- Run one suite with `npm test -- --runInBand --runTestsByPath src/verification/roles.test.ts`. The npm script supplies the Node flag Jest needs.
- Run `npm run check` for code changes. `npm run check:client` alone builds and loads the Discord client without logging in. `npm start` reads `.env` and connects to real services.

## Discord changes

- Register commands, persistent buttons, modals and events in the corresponding `index.ts`. Test the entry point and call `.toJSON()` on builders to catch invalid payloads.
- Posted buttons survive deployments. Preserve their `customId` format and test an existing message. Flag changes to public command definitions for the bot owner to refresh with `/deploy global`.
- For private confirmations, scope buttons to the requesting user and message. Recheck permissions and the proposed change before writing. Cover cancellation and stale previews.

## Verification

For identity, imports, overrides or role sync, read the [verification guide](docs/verification-roles.md#for-contributors). Keep decisions pure in `src/verification/`. Previews and writes share the planner through `src/services/roleAssignmentService.ts`. Use synthetic profiles and roster data in tests.
