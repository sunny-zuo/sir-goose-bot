# Sir Goose Bot

Sir Goose Bot is a Discord bot built for University of Waterloo Discord servers. It offers a variety of features, including button roles (reaction roles but with buttons), moderation tools, and a highly customizable UWaterloo authentication/verification system that allows users to be assigned roles based on their program and/or year of study.

Sir Goose is built using discord.js v14, with full support for slash commands and buttons!

## Features

-   **Verification**: Let users link their Discord with their UWaterloo identity and automatically assign roles based on their program of study and their year. [Read the guide](https://sir-goose.notion.site/sir-goose/Setting-Up-Verification-0f309b2a00fc4e198b5f2182d2452fcd) on setting up verification for your server!

-   **Verification Rule Builder**: Customize verification role assignment to be as specific as you want using [a web interface](https://sebot.sunnyzuo.com/).

-   **Moderation**: Ban users and all alt accounts linked via their UWaterloo identity. Perform bulk role modifications.

-   **Role Assignment**: Let users self-assign roles using button roles. They work just like reaction roles, but with buttons!

-   **UWaterloo Focused Commands**: View information about a UWaterloo courses using the `/course` command.

-   **And more!** Use `/help` for a full list of commands.

## Button roles

With **Manage Server** and **Manage Roles**, run `/buttonrole create` in the channel where members should pick roles. Choose up to 25 roles and optionally write a message. Only you see the preview until you choose **Post**.

Select a button in the preview to move it, swap it with one in a full row, or remove it. **Start row here** moves that button and everything to its right to a new row. For example, in `Math · CS · 2028 · 2029`, select **2028** to put both years on their own row. Choose **Done** to return to the preview.

To change an existing post, open its message menu and choose **Apps → Edit role buttons**, or use `/buttonrole edit` with the message link or ID. **Save changes** updates the original post. Removing a button leaves members’ current roles alone.

## Verification role management

Sir Goose uses the first matching rule. A sync can remove a role someone assigned manually, so use dedicated verification roles. Use **Preview changes** in `/verifyall` or after saving rules to review the impact privately. For unverified members, both `/verifyall` and `/verifycheck` only add missing unverified roles. [See examples, override precedence and the rollout checklist](docs/verification-roles.md).

Use the [rule builder](https://sebot.sunnyzuo.com/) to choose departments, order rules and set **Unverified roles**. Start with the current JSON from `/verifyrules`. In **Update Rules**, paste the export or upload a JSON file to [preview the changes](docs/verification-roles.md#changing-rules) privately. Preview your own roles during setup or test another member once verification is on. Saving and syncing are separate steps. The [guide for AI assistants](https://sebot.sunnyzuo.com/llms.txt) includes department mappings and sample rules.

Admins with **Manage Server** and **Manage Roles** can [check verification](docs/verification-roles.md#checking-verification) privately with `/verifycheck`. Choose a member to review their roles or leave the member blank to check the server. On any server with verification enabled, use `/verifyoverride` or the member menu to [create a server override](docs/verification-roles.md#managing-server-overrides).

## Installation

You can add Sir Goose to your server using [this link](https://discord.com/api/oauth2/authorize?client_id=740653704683716699&permissions=8&scope=bot%20applications.commands)!

To self-host, install [Node.js 26 LTS](https://nodejs.org/en/download) with its bundled npm. Development, CI and the production image use the version in `.nvmrc`. If you have nvm, run `nvm install` and `nvm use` in the checkout.

```sh
git clone https://github.com/sunny-zuo/sir-goose-bot.git
cd sir-goose-bot
npm ci
```

Copy `.env.example` to `.env` and fill in the settings. Run `npm start` to build and launch with the local environment file. The container takes its settings from Compose.

For Microsoft sign-in, set `TENANT_ID`, `CLIENT_ID`, `CLIENT_SECRET` and `SERVER_URI`. Use a public HTTPS origin such as `https://example.com` with or without a trailing slash. Register `https://example.com/authorize` using your own domain. HTTP is accepted only for local development on a loopback address. If these settings are missing or the origin is invalid, existing role syncs still work and Sir Goose leaves pending links untouched.

### Development checks

Run `npm run check` to typecheck, lint, run the tests, build and load the compiled Discord client. These checks work without a `.env` file, Discord token or running database.

On Windows with fnm, run `fnm install` in the checkout to install the pinned Node version. If your shell uses a different default, run `fnm exec --using=.nvmrc npm.cmd ci` and `fnm exec --using=.nvmrc npm.cmd run check`. This leaves the default unchanged.

| Task | Command |
| --- | --- |
| Run one test file | `npm test -- --runInBand --runTestsByPath src/verification/roles.test.ts` |
| Check types or lint | `npm run typecheck` or `npm run lint` |
| Run all tests | `npm test -- --runInBand` |
| Build and check command registration without logging in | `npm run check:client` |

CI runs the same client check in the production image with networking disabled.

The tests use temporary MongoDB instances and simulated Discord and Microsoft requests. The first run downloads a MongoDB binary. Set `MONGOMS_SYSTEM_BINARY` and `MONGOMS_VERSION` to use a local binary. Use `npm test` so Jest can load the MongoDB driver's dynamic imports. The production build excludes tests.

Use `npm ci` for the locked dependency set. The project disables install scripts, pins direct dependencies and sets a [five-day minimum release age](https://docs.npmjs.com/cli/v11/using-npm/config/#min-release-age) for resolving updates. Check the lockfile diff, package ownership and release dates before upgrading. Run `npm audit` and `npm audit signatures`. The `glob` and `minimatch` overrides keep the development tools on patched versions. Revisit them when their parents accept the fixes directly.

### Upgrading the verification bot

- Use a supported MongoDB deployment. The [MongoDB driver requires server version 4.4 or later](https://www.mongodb.com/docs/drivers/node/current/reference/upgrade/). The database user needs permission to create indexes. Startup waits for a unique index that limits each Discord user to one pending link.
- Existing **Request Verification Link** buttons in servers keep working. Server admins do not need to repost anything or change settings. Existing profiles, imported roster hashes and assigned roles carry over.
- Deploy the bot and web routes together. Personal **Verify** links sent in DMs before the upgrade open a recovery page. Members can request a fresh link with `/verify`, or `/reverify` if already linked.
- If Discord blocks a DM, Sir Goose shows the same **Verify** button in a private reply. Members can open a link in more than one tab. The first successful sign-in consumes it. Requesting a replacement or reaching six hours from issue also invalidates it.
- Sir Goose uses one-time OAuth state and [PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) without browser cookies or local storage. [Microsoft manages its own sign-in cookies](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-web-browser-cookies). Keep verification URLs, OAuth queries and credentials out of reverse proxy logs.
- The app no longer reads `AES_PASSPHRASE`. Keep the previous setting available if you need to roll back the release.

## Production Deployment on Oracle Cloud

The default Compose deployment runs only the bot and Watchtower. Caddy and the monitoring services are opt-in through profiles:

```sh
docker compose --profile edge --profile monitoring up -d
```

For an Oracle free-tier VM using Cloudflare Tunnel, create `docker/cloudflared/.env` from its example and add the tunnel token. Then run:

```sh
docker compose -f docker-compose.yml -f docker-compose.oracle.yml up -d
```

In Cloudflare Zero Trust, route the public hostname to `http://sir-goose:5000`. The VM does not need inbound ports `80` or `443`.

The container healthcheck reports whether the web app is accepting requests. The web server starts once Discord is ready. If it cannot bind `PORT` (default `5000`), the bot exits with an error so Compose can restart it. A failure to bind the optional metrics listener on port `8080` only logs an error.

The production container runs as UID/GID `1000`. Before starting it on a new host, give it access to its bind mounts:

```sh
mkdir -p logs src/data/verification
sudo chown -R 1000:1000 logs src/data/verification
```

### Updating

Automatic updates are disabled by default. To update the bot manually:

```sh
docker compose pull sir-goose
docker compose up -d sir-goose
```

To re-enable automatic bot updates temporarily, start Compose with the `updates` profile.

### Log retention

Copy the logrotate policy and Docker log limit configuration:

```sh
sudo cp docker/logrotate.conf /etc/logrotate.d/sir-goose
sudo systemctl restart docker
```

`docker/daemon.json` is a reference configuration for Docker's stdout log limits. If `/etc/docker/daemon.json` already exists, merge these settings into it instead of overwriting the file:

```json
{
    "log-driver": "json-file",
    "log-opts": {
        "max-size": "10m",
        "max-file": "3"
    }
}
```

Recreate running containers after changing Docker's logging settings, then verify the rotation policy:

```sh
docker compose up -d --force-recreate
sudo logrotate --debug /etc/logrotate.d/sir-goose
```

## Contributing

All contributions are welcome! If you encounter a bug, have a feature request or have any ideas for improvement, please create a new issue.
