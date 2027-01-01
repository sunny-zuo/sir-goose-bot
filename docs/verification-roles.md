# How Sir Goose chooses verification roles

## For server admins

**Use dedicated roles for verification.** When Sir Goose syncs a verified member, it can add or remove any role listed in the server's current verification rules. This includes roles granted manually or by another bot. Give permanent exceptions a separate role with the appropriate channel permissions.

Sir Goose syncs on member join, verification, account updates and server override changes. The owner can request a sync after a global override change. A deployment or a rule import alone does not rewrite every member's roles.

| Event | Member without a linked profile or complete override |
| --- | --- |
| **Sync roles** in `/verifycheck` or a bulk update | Add missing unverified roles. Keep all existing roles, even when removing old roles from verified members. |
| Member joins | Apply the configured unverified roles, if any. |
| Last qualifying override is revoked and roles are synced | Remove verification roles they no longer qualify for and apply the configured unverified roles. |
| Member requests a sign-in link | Leave their roles alone until sign-in succeeds. |

A complete override counts as verified even without Microsoft sign-in. A linked member whose profile matches no rule can still lose outdated roles.

In a server, `/verify` syncs your roles if your profile or overrides qualify. In a direct message, `/verify` checks your servers if you have a linked Microsoft profile and edits the same message when the check finishes. Otherwise it sends you a sign-in link, even if an override grants you roles in a server.

If a role update fails or is blocked, the DM names up to five affected servers. Run `/verify` in one of those servers for a private explanation. Sir Goose leaves a server unnamed when the lookup fails and suggests trying again later. If you have no servers using verification, the reply links to the setup guide.

If Sir Goose can't send you a DM, your **Verify** button appears in a private reply instead. Keep the link private and only use a link you requested yourself.

After sign-in, the result page shows the server you started from first. Expand **Other servers** to see your roles elsewhere. If you started in a DM, the list opens automatically. Keep the result link private. It shows server and role names for five minutes.

If a role update fails, your Waterloo account stays linked. Run `/verify` in that server to try again. **Check roles** repeats the check in Discord. Use **Sign in with Waterloo** or `/reverify` to link or refresh your Waterloo profile, even when overrides apply. An incomplete response from Microsoft leaves your previous profile and roles intact.

### Example

Suppose the server has these rules in order.

| Condition | Roles |
| --- | --- |
| Software Engineering, entrance year 2023 | Verified, SE, SE 2028 |
| Any Software Engineering student | Verified, SE |
| Any verified student | Verified |
| Unverified members | Waiting |

Only the **first matching verification rule** applies. Include every role you want to grant in that rule. The last row is a separate setting for unverified members.

A member who moves from SE to CS keeps Verified, loses SE and SE 2028, and keeps unrelated roles such as Moderator. If you omit the catch-all rule, this member gets no verification roles. They still have a verified profile and do not receive Waiting.

If an admin gave someone Verified by hand and they have no linked profile or complete override, `/verifyall` adds Waiting and leaves Verified in place.

### Checking verification

You need **Manage Server** and **Manage Roles** across the server. Only you can see the result. Running a check leaves roles and nicknames alone.

- Run `/verifycheck` to check the rules and Sir Goose’s access to the roles. If you use nickname updates or the moderation log, the check also covers those permissions.
- Run `/verifycheck member:@Sam` or choose **Apps → Check Verification** on Sam’s profile. You’ll see their verification status for this server, the first matching rule number, expected roles and any proposed changes. A blocked check explains what to fix. The reply omits Waterloo profile details.
- **Sync roles** applies the listed changes to that member only, leaving their nickname alone. Sir Goose checks your permissions and the proposed changes again. If the preview is out of date or a role update fails, run `/verifycheck` again and select the same member.
- **Create override** opens the [server override form](#managing-server-overrides) with the member selected. If a server override is active, choose **View override** to review it privately.

### Changing rules

1. Open `/verifyrules` or **View Rules** in `/config`. For a new server, create the roles in Discord first. Give each a unique name. Use **Next** and **Prev** to browse longer lists. To edit existing rules, use **Show JSON** or download the attached file and import it into the [rule builder](https://sebot.sunnyzuo.com/).
2. Find a department by program, abbreviation or code. **Starts with** lets you choose or type a prefix. For example, `ENG/` covers Engineering except Software Engineering, which uses `VPA/Software Engineering`. **Contains** looks for text anywhere in the department code. Check a department and start year with **Test rules**.
3. Put specific rules first. Select the copy icon next to Edit to make a variation. **Add copy** inserts it above the original. Drag rows to reorder them, or use the six dots to enter a position or move with the arrow keys. On a touchscreen, hold a row before dragging or drag the dots directly. **Skipped** means earlier rules cover every possible match. Select a rule number in that warning to see the earlier rule.
4. Set **Unverified roles** for people who join or sync before verifying. You can use them without any verified rules. When someone verifies, Sir Goose removes these roles unless their first matching rule also grants them. Unrelated roles stay untouched.
5. Export from the builder and choose **Update Rules**. Paste up to 4,000 characters or upload one `.json` file up to 64 KB. Include at least one verified rule or unverified role.
6. Review the changes privately. **Simulated roles for @member** starts with your account and shows what a normal sync would add or remove. Once verification is on, **Test with another member** shows someone else’s matching rule and expected roles. The selected member stays visible as you page through changes. A match can tell you about their program or start year. **Cancel** or let the preview expire after ten minutes to leave everything as it was.
7. **Save rules** replaces the entire ruleset, including unverified roles. A missing `unverified` section or an empty list clears those roles from the rules. Sir Goose keeps nickname settings and tracks roles by ID. If verification is off, choose **Enable verification** after saving or turn it on later in `/config` → **Verification**. Saving or enabling verification leaves existing members’ roles unchanged.

The builder restores the last saved draft on refresh when the browser allows session storage. **Undo** (Ctrl/Cmd+Z) reverses up to 20 changes, including imports. Refreshing clears undo history and unsaved form input.

To go back, open `/verifyrules` → **Restore previous**, review the changes and choose **Restore rules**. Sir Goose keeps one previous ruleset. Repairing a deleted or inaccessible role preserves the last usable backup. A renamed role keeps its ID, but a deleted role must be replaced in the builder. If members’ roles have already changed, review the sync options below.

### Syncing roles after a change

After saving rules or enabling verification, choose whether to update existing members. You can also start an update from `/verifyall`.

- **Preview changes** privately shows who would gain or lose roles, with up to three examples and any nickname changes. Sir Goose checks members again before updating them.
- **Update now** applies the current rules immediately. Verified members can lose roles, even ones assigned manually. Unverified members only get missing roles.
- **Not now** leaves existing roles alone. The new rules apply the next time each member syncs.

If you take a role out of every rule, members keep it by default. This may preserve access to private channels. To remove it, choose **Preview changes** right after saving. If verification is off, first choose **Enable verification** in the same message. The preview lists the old roles separately and lets you keep them or remove them from verified members. If that’s the only decision, choose **Keep** or **Remove**.

Sir Goose only offers removal when it can manage and show the entire list and at least one member might be affected. Cancelling a preview after an import returns you to the saved rules. A later `/verifyall` only applies the current rules.

#### Progress and recovery

- Only one preview or update can run at a time in a server. The progress bar and totals exclude bots. Other skipped members still count. `/verifyall` shows update progress in the channel. Updates after saving rules stay private.
- **Cancel update** stops after the current member. Completed changes stay in place. Run `/verifyall` to apply the current rules again. Check old roles separately if you cancelled their removal.
- If some updates fail, the admin gets a private report with up to three examples. The **Retry** button shows how many members it will check, including those beyond the examples. It keeps the original removal choice, rechecks permissions and settings, then reads each member’s current roles. The original message shows the revised totals after each retry. If the report expires, check old roles manually.

#### Troubleshooting

- A prompt to replace a role by name shows both IDs. Confirm only if the new role should take over every reference to the previous role. A renamed, deleted or ambiguous role requires a fresh review.
- Disabled verification, empty or invalid rules, missing or unmanageable roles, failed lookups, active bans and incomplete linked profiles without a complete override prevent role updates. Bot accounts are skipped.
- If a rule is invalid, check the indicated rule number in `/verifyrules`. A missing role appears by saved name and ID. Replace it in the rules. For a role that still exists, check **Manage Roles** and place Sir Goose above that role.
- Sir Goose retries a failed member lookup once before writing roles. If a write fails, it stops on that role for that member. Check **Manage Roles** and move the Sir Goose role above the affected role before trying again.
- If an override is deleted but the role update fails, check the member’s roles manually. `/verifyall` cannot remove stale access from an unverified member.
- The moderation log can include the banned Discord ID when a different account uses the same Waterloo identity. The member-facing reply keeps the other account private.

### Which identity applies?

A complete verified Microsoft profile or a complete set of override fields establishes eligibility for verification roles. An override does not prove Microsoft sign-in or modify the stored Waterloo profile. This distinction also applies to welcome messages and verification statistics.

| Attribute | Precedence from highest to lowest |
| --- | --- |
| Department | Server override, global override, otherwise the profile department plus imported departments |
| Entrance year | Server override, global override, imported year, Microsoft account creation year |

Use the newest active override in each scope. A server override takes precedence even if a global override was created later. A year-only override keeps extra imported departments. A department override replaces the complete list of departments. Overrides from both scopes can together supply the two required fields. An import alone cannot grant eligibility.

### Managing server overrides

Every server with verification enabled can use overrides. Admins with **Manage Server** and **Manage Roles** across the server can change a member’s department or entrance year for this server. Their linked Waterloo profile and roles in other servers stay unchanged.

1. Run `/verifyoverride create` or choose **Apps → Create Verification Override** from a member’s menu. Select up to ten members who should receive the same override.
2. Choose a department, an entrance year or both. Leave a field blank to inherit it. To use a value outside the lists, supply `department` or `entranceyear` with the slash command. For example, `/verifyoverride create user:@Sam entranceyear:2017` preselects Sam and 2017 while keeping Sam’s departments.
3. Submit the form for a private preview. Check additions and removals for each member, including any attached text file. If someone needs another field or already has an override, **Edit** the selection. No member in the group gets an override until the whole selection passes review.
4. Choose **Create** within ten minutes of the preview. Sir Goose checks permissions and recomputes the changes before saving. **Edit** reopens the form with your selections. **Cancel** leaves everyone unchanged.

If the expected roles change before you confirm, choose **Review again** to see the new preview with your selections intact. If no rule matches a saved override, check `/verifyrules`.

Use `/verifyoverride list` or `/verifyoverride view` to see the active server override and expected roles. To revoke it, choose **Review deletion** or run `/verifyoverride delete`. Review the changes before choosing **Delete override**. Overrides persist across rejoins until an admin deletes them. The list refreshes when you change pages or delete an override from it.

If the expected roles change between saving and syncing, Sir Goose warns you to check the member’s roles. For a deletion, it still removes roles that both the preview and the current rules say to remove.

You can revoke an override after someone leaves the server. If older data contains multiple active overrides for a member, `/verifyoverride list` shows only the newest one. Deleting it can bring an earlier override back into effect. The deletion preview accounts for this. Global override details stay private to the bot owner.

## For contributors

The rule builder source lives in the [sir-goose-fe repository](https://github.com/sunny-zuo/sir-goose-fe). Run `npm run check` there and copy the contents of a clean `out/` build to `src/web/public/`. Remove obsolete generated files from that directory. Keep `assets/goose.png` and the separately maintained verification pages. Test `/` and `/llms.txt` through the bot. Keep department values aligned with [VerificationDepartmentList](../src/types/Verification.ts).

1. [Identity resolution](../src/verification/identity.ts) receives plain profile, import and override values. The special January through May 2020 migration maps Microsoft timestamps to 2019 in UTC. An explicit override or imported year of 2020 remains 2020.
2. [Role planning](../src/verification/roles.ts) validates the whole configuration before selecting a rule. Comparisons ignore department case. A year condition uses the rule year or the legacy base year. Upper means an earlier entrance year and lower means a later one. Both are strict.
3. The [guild adapter](../src/services/guildRoleRules.ts) checks Discord role availability and applies the temporary removal policy for two existing servers. The planner adds missing roles and removes managed roles outside the desired set. Bulk sync and the single-member sync in `/verifycheck` only add missing roles for unverified members. The same role can appear in multiple rules. No caller needs previous profile attributes or an assignment history.
4. [The Discord adapter](../src/services/roleAssignmentService.ts) checks eligibility to run, prepares the same plan for previews and writes, and applies one role ID at a time. Removal precedes addition. A later Discord failure can leave a partial update. Recompute from the current member state on retry. Nickname or logging failures do not undo role changes.
5. The bot queues overlapping role writes for one server member. [Override storage](../src/services/verificationOverrides.ts) checks for active overrides when an admin confirms and rejects overlapping creates for the same person and scope. Both guards operate within one bot process. Multiple writers would need coordination across processes.
6. [Bulk sync](../src/services/bulkRoleSync.ts) loads the [member list](https://docs.discord.com/developers/resources/guild#list-guild-members) in pages before writing, so admins can sync immediately after previewing without hitting the [full Gateway request limit](https://docs.discord.com/developers/change-log#introducing-rate-limit-when-requesting-all-guild-members). A preview can separate cleanup removals in one pass because released roles only extend the set of roles that verification can remove.
7. [Bulk controls](../src/interactions/bulkSync/flow.ts) are scoped to the requester and message. The per-server guard only covers active work in this bot process. The five-minute prompts, approved cleanup list and failed member IDs live in memory. A restart ends the session.

The [result page](../src/web/verificationPage.ts) and its [assets](../src/web/verification-assets/) are maintained separately from the generated rule builder in `src/web/public/`. Keep the shared `/assets/goose.png` icon when updating that bundle. [Result tracking](../src/web/verificationResults.ts) uses a separate random key in the redirect fragment. The browser sends it only in the Authorization header of `/verified/status`. Checks continue after the page stops polling. Refreshing reads the result without contacting Microsoft or writing roles again.

Run `npm test -- --runInBand` and `npm run typecheck`. The domain tests use plain objects. Integration tests use a temporary MongoDB and simulated Discord members. No Discord token or live database is required.

### Before deployment

#### Student verification

- Forward the Authorization header on `/verified/status` without logging it. The callback and status requests use the same bot process. A restart discards display results. Members can still use `/verify`.
- Test an existing button, `/verify` and `/reverify` on desktop and mobile with DMs open and closed. Check that the role list appears after sign-in and that retrying a failed role update needs no second sign-in. Existing server panels and command definitions need no changes.

#### Verification checks and server overrides

- After deploying the bot, the owner runs `/deploy global` to register `/verifycheck` and **Check Verification**. Existing servers need no setup. The previous `verify-override-preview` and `verify-override-guilds` settings have no effect. Existing overrides remain in place.
- In a test server, try the slash commands and member menus. Check the rule number, cancellation, a changed preview and a moderator losing **Manage Roles** before confirmation. Confirm a sync affects only the selected member in that server.
- Open **Create override** from a check. Try a partial override, a multi-member preview, **Edit** and deletion. Check that only the bot owner can use `/globaloverride`.

#### Rule imports

- The existing command, posted buttons and older paste form still work. A new command deployment is unnecessary. Check a small paste, a file over 4,000 characters, cancellation, stale settings and restoration on a test server.
- [The upload reader](../src/interactions/ruleImport/input.ts) accepts a Discord attachment only, rejects redirects and limits both the reported and streamed size to 64 KiB. [The import service](../src/services/ruleImport.ts) checks the same text against fresh server roles on confirmation. Restoration checks stored role IDs directly. A save records the previous rules in the same server document only if Sir Goose can still apply them.

#### Unverified roles

- Every server can import and export unverified roles. Updates require **Manage Server** and **Manage Roles**. The old `enable-unverified-rules` setting has no effect. Existing rules stay in place until an admin saves an update.
- Test a fresh import, a clear and an unverified-only ruleset. Check a join, sign-in and removal of the last qualifying override. Verify that bulk cleanup adds missing unverified roles and preserves manual grants for unverified members.
- The owner can run `/deploy global` to refresh the description of `/verifyall`. The existing command works with the updated bot.

#### Role synchronization

- Audit roles shared with manual grants, reaction roles or other bots. Move exceptions outside verification before the next sync. All servers use the same policy.
- UWaterloo WiE and Co-op Connection retain their existing removal on verification. Sir Goose does not start granting those two roles on join. Before migrating them to regular unverified settings, check who grants each role today and confirm the intended join behavior.
- Validate profile imports in `src/data/verification` before restarting. Set `type` to `uwid` for raw IDs or `hash` for 64-character hexadecimal SHA-256 values. The text converter produces raw IDs and skips existing JSON files. Add the intended `department` or numeric `entranceYear` before loading the file. Files load in filename order. Conflicting years produce a warning and the last value wins. A malformed file prevents startup to avoid syncing with a partial identity dataset. Check the filename, field or zero-based `ids` index. A JSON syntax error includes the line and column when the parser provides them. The bot omits roster values from its error messages.
- In a test guild, exercise a returning verified member, an unverified member, a program change, an override deletion and a failed role write. Verify that unrelated roles survive and the next sync has no further changes.
- Preview a cleanup after a rule import with one verified and one unverified member holding an old role. Confirm that only the verified member loses it. Cancel a second run midway and check the results. After a failed update, retry from the private report and verify that members who succeeded are left alone.
- Preview with `/verifyall` and start a sync from that private message. Only the progress and totals should appear in the channel. Try a second admin’s controls, a changed ruleset and revoked permissions. The bulk sync changes need no command registration.
