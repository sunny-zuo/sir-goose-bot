# How Sir Goose chooses verification roles

## For server admins

**Use dedicated roles for verification.** When Sir Goose syncs a member, it can add or remove any role listed in the server's current verification rules. This includes roles granted manually or by another bot. Give permanent exceptions a separate role with the appropriate channel permissions.

Sir Goose syncs on member join, verification, account updates and server override changes. The owner can request a sync after a global override change. A deployment or a rule import alone does not rewrite every member's roles.

| Event | Member without a linked profile or complete override |
| --- | --- |
| `/verifyall` or either sync option after a rule import | Skip this member entirely, including any cleanup of old roles. |
| Member joins | Apply the configured unverified roles, if any. |
| Last qualifying override is revoked and roles are synced | Remove verification roles they no longer qualify for and apply the configured unverified roles. |
| Member requests a sign-in link | Leave their roles alone until sign-in succeeds. |

A complete override qualifies a member for bulk sync even without Microsoft sign-in. A linked member whose profile matches no rule is also eligible for sync. They can lose outdated roles.

In a server, `/verify` syncs your roles if your profile or overrides qualify. In a direct message, `/verify` checks your servers if you have a linked Microsoft profile and edits the same message when the check finishes. Otherwise it sends you a sign-in link, even if an override grants you roles in a server.

If a role update fails or is blocked, the DM names up to five affected servers. Run `/verify` in one of those servers for a private explanation. Sir Goose leaves a server unnamed when the lookup fails and suggests trying again later. If you have no servers using verification, the reply links to the setup guide.

If Sir Goose can't send you a DM, your **Verify** button appears in a private reply instead. Keep the link private and only use a link you requested yourself.

After Sir Goose saves your Microsoft profile, you can return to Discord while your roles update. If a role is missing, run `/verify` in that server. Use `/reverify` to link or refresh your Microsoft account even when overrides apply. An incomplete response from Microsoft leaves your previous link and roles intact.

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

### Changing rules

- Review roles with `/verifyrules` or `/config`. Use unique role names when importing. Sir Goose manages Discord role IDs after import.
- **Sync now** applies the new list to linked members and members with complete overrides. **Skip** leaves roles alone until each member next syncs.
- Removing a role's last reference releases that role. Existing holders keep it by default, which can preserve access. Check the roles listed when you save, even if you were repairing a broken rule or the new settings prevent a sync.
- When offered, **Sync and remove old roles** also removes every listed released role from synced members, including manual grants. This option is only available at import time when the entire list fits and Sir Goose can manage it. A later `/verifyall` only manages the current list.
- The rule builder does not yet support editing unverified roles. It omits the unverified section. Imports preserve those roles when the section is absent. When unverified editing is enabled, include `"unverified":{"roles":[]}` to clear them. When editing is disabled, attempts to change or clear them are rejected.
- A prompt to replace a role by name shows both IDs. Confirm only if the new role should take over every reference to the previous role. A renamed, deleted or ambiguous role requires a fresh review.
- Disabled verification, empty or invalid rules, missing or unmanageable roles, failed lookups, active bans and incomplete linked profiles without a complete override prevent role updates. Bot accounts are skipped.
- If a rule is invalid, check the indicated rule number in `/verifyrules`. A missing role appears by saved name and ID. Replace it in the rules. For a role that still exists, check **Manage Roles** and place Sir Goose above that role.
- The progress bar counts members processed, including skips. The public result reports how many were updated, already up to date or failed. If there were failures, the admin who confirmed the sync gets a private follow-up with up to three members and their errors. It excludes blocked and skipped members. If the private reply expires, the details stay out of the channel.
- Sir Goose retries a failed member lookup once before writing roles. If a write fails, it stops on that role for that member. Check **Manage Roles** and move the Sir Goose role above the affected role before trying again. Review old roles separately if a cleanup was interrupted.
- If an override is deleted but the role update fails, check the member’s roles manually. They may now be unverified, so `/verifyall` will skip them.
- The moderation log can include the banned Discord ID when a different account uses the same Waterloo identity. The member-facing reply keeps the other account private.

### Which identity applies?

A complete verified Microsoft profile or a complete set of override fields establishes eligibility for verification roles. An override does not prove Microsoft sign-in or modify the stored Waterloo profile. This distinction also applies to welcome messages and verification statistics.

| Attribute | Precedence from highest to lowest |
| --- | --- |
| Department | Server override, global override, otherwise the profile department plus imported departments |
| Entrance year | Server override, global override, imported year, Microsoft account creation year |

Use the newest active override in each scope. A server override takes precedence even if a global override was created later. A year-only override keeps extra imported departments. A department override replaces the complete list of departments. Overrides from both scopes can together supply the two required fields. An import alone cannot grant eligibility.

Use `/verifyoverride` to preview changes before creating or deleting a server override. The private preview compares against the member's current Discord roles. If the list is too long to display, review the attached text file for all additions and removals. You have ten minutes to select members and confirm creation. At confirmation, Sir Goose checks the full plan again. If eligibility or the role changes differ, start over to review the new preview.

You can revoke an override after someone leaves the server. If older data contains multiple active overrides for a member, `/verifyoverride list` shows only the newest one. Deleting it can bring an earlier override back into effect. The deletion preview accounts for this. Global override details stay private to the bot owner.

## For contributors

1. [Identity resolution](../src/verification/identity.ts) receives plain profile, import and override values. The special January through May 2020 migration maps Microsoft timestamps to 2019 in UTC. An explicit override or imported year of 2020 remains 2020.
2. [Role planning](../src/verification/roles.ts) validates the whole configuration before selecting a rule. Comparisons ignore department case. A year condition uses the rule year or the legacy base year. Upper means an earlier entrance year and lower means a later one. Both are strict.
3. The [guild adapter](../src/services/guildRoleRules.ts) checks Discord role availability and applies the temporary removal policy for two existing servers. The planner returns the reason, desired role IDs and changes. Add desired IDs the member lacks. Remove held IDs in the managed set that are absent from the desired set. The same role can appear in multiple rules. No caller needs previous profile attributes or an assignment history.
4. [The Discord adapter](../src/services/roleAssignmentService.ts) checks eligibility to run, prepares the same plan for previews and writes, and applies one role ID at a time. Removal precedes addition. A later Discord failure can leave a partial update. Recompute from the current member state on retry. Nickname or logging failures do not undo role changes.
5. The bot queues overlapping role writes for one server member. [Override storage](../src/services/verificationOverrides.ts) checks for active overrides when an admin confirms and rejects overlapping creates for the same person and scope. Both guards operate within one bot process. Multiple writers would need coordination across processes.

Run `npm test -- --runInBand` and `npm run typecheck`. The domain tests use plain objects. Integration tests use a temporary MongoDB and simulated Discord members. No Discord token or live database is required.

### Before deployment

- Audit roles shared with manual grants, reaction roles or other bots. Move exceptions outside verification before the next sync. All servers use the same policy.
- UWaterloo WiE and Co-op Connection retain their existing removal on verification. Sir Goose does not start granting those two roles on join. Before migrating them to regular unverified settings, check who grants each role today and confirm the intended join behavior.
- Validate profile imports in `src/data/verification` before restarting. Set `type` to `uwid` for raw IDs or `hash` for 64-character hexadecimal SHA-256 values. The text converter produces raw IDs and skips existing JSON files. Add the intended `department` or numeric `entranceYear` before loading the file. Files load in filename order. Conflicting years produce a warning and the last value wins. A malformed file prevents startup to avoid syncing with a partial identity dataset. Check the filename, field or zero-based `ids` index. A JSON syntax error includes the line and column when the parser provides them. The bot omits roster values from its error messages.
- In a test guild, exercise a returning verified member, an unverified member, a program change, an override deletion and a failed role write. Verify that unrelated roles survive and the next sync has no further changes.
