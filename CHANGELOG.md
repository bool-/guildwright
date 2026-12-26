# Changelog

Every release of the `guildwright` package. The module contract is a public API from 1.0.0: a
change to `PortRegistry` or any port's methods, `ModuleDefinition`, the core events, the workflow
inputs, the approval MAC, or any file under `template/` is a **major** version and is listed under
`BREAKING:`. New optional behaviour is a minor version. To upgrade a module repository, see
`docs/SETUP.md` section 10.

## 4.0.0-beta.3

Beta for 4.0.0, published under the npm `next` tag; `latest` stays on 3.0.0. The build workflow is
unchanged since 4.0.0-beta.2.

### Each server has its own modules

- **`/modules list`, `/modules on` and `/modules off`** choose which modules a server has. By default
  anybody who manages the server can use them (`modules.manage`), and every server chooses from the
  same list. The built-in modules are always on.
- **An upgrade takes nothing away.** The first start turns every loaded module on in every server the
  bot is already in.
- **BREAKING: after that, a module you add is off everywhere** until somebody runs `/modules on`, and
  a server the bot joins starts with only the built-in commands.
- **Commands that work in direct messages still do**, for anybody who shares a server with the bot. A
  direct message belongs to no server, so no server's switch applies there. `/help` in one lists only
  the commands that work there.
- A module that is off answers nothing in that server: no command, button, menu, form or message
  prefix. Its data is kept, and its jobs and event subscribers still run. `/help` leaves it out.
- With `DISCORD_DEV_GUILD_ID` set, only the built-in commands are limited to that server.
- BREAKING: `PortRegistry` has a new `modules` port, and `help` declares it.
- BREAKING: `modules` is now a built-in module id. Rename a module of your own that uses it, or the
  bot refuses to start.
- BREAKING: `template/.env.example` changed.

### Upgrading

1. Upgrade the engine and restart. No migration and no new permission.
2. The server lists replace the global one, so a command may be missing or show twice for up to an
   hour while Discord catches up.

## 4.0.0-beta.2

Beta for 4.0.0, published under the npm `next` tag; `latest` stays on 3.0.0. It changes the build
workflow, so run `guildwright template apply` again; see "Upgrading" at the end of this entry.

### Only the bot owner appoints approvers

- **`builder.approve` and `repos.manage` can be granted only by the `DISCORD_OWNER_ID` account, and
  only to a user.** Before, anybody with Manage Server could run `/access grant` for any key, so in
  a server allowed to build, a manager could file a request, make a second account of theirs an
  approver, and run a prompt of their choosing in the operator's repository. A role is refused
  because server managers decide who holds one. Every other key is granted as before, and anybody
  with `access.manage` can still list and revoke these two.
- **Existing grants are checked again.** One of these two keys that was granted by anybody else, or
  to a role, no longer counts. The boot log names each one, and `/access list` marks it `(ignored)`.
- **`/request retry` dispatches only for somebody who could approve the request.** For anybody else,
  its requester included, a failed build goes back to an approval card, as an expired one always
  did. Before, one approval was enough to run a failed build again `maxRetries` times.
- **The approver is checked again before a build is dispatched**, when the job starts and right
  before the dispatch. The request row now records them
  (migration `0009_approver.sql`). If they may no longer approve, or nobody is on record, nothing is
  dispatched and the request goes back to an approval card. This does not count as a retry
  (migration `0010_approval_voids.sql`). A build that already started is left alone: if a dispatch
  was attempted and its run not found yet, the bot looks for the run first and follows it. It does
  the same before failing a request that is out of dispatch attempts.
- **A build job that outlives its approval leaves the request alone.** One that is run again, or
  given up on after its deadline, no longer fails a request that is waiting for an approval or has a
  newer one.
- **When several runs carry one approval, the bot follows the first**, the only one the workflow can
  have accepted. `BuildsPort.findRunByName` takes an optional `pick: 'oldest'` for this.
- **A `/repo use` link counts only while its author may choose the repository**: the owner, or a user
  who holds a `repos.manage` grant the owner made. A server with any other link, or one with no
  author on record, builds nothing until it is linked again; it does not fall back to the default
  repository. That includes requests already filed: they cannot be approved, retried or dispatched.
  One that was already approved goes back to an approval card, and that does not count as a retry.
  The boot log names each one, and `/repo show` says it is ignored.
- **The approval card names the repository** when the bot is configured for several.
- BREAKING: `ReposPort.target` can answer `{ kind: 'ignored', key, linkedBy }`. `resolve` is null.
- `guildwright doctor` reports a placeholder `DISCORD_OWNER_ID` (one digit repeated) as a problem.
- New optional `grantableBy: 'operator'` on a permission declaration, for a module whose key reaches
  outside the server it is used in. Omitted means `'server-manager'`, which is today's behaviour.
  Any other value stops the boot.
- BREAKING: `AccessPort.grant` and `grantByKey` refuse such a key unless the operator is granting it
  to a user, and `check` ignores any other grant of it.

### Choose the servers the bot serves

- **New optional `DISCORD_ALLOWED_GUILD_IDS`.** In a server that is not listed the bot ignores every
  command, and it leaves: at startup, and as soon as it is added to a new one. `BUILDER_GUILD_IDS`
  and `DISCORD_DEV_GUILD_ID` count as listed. A server that was only linked with `/repo use` does
  not, and a request already approved there is not dispatched.
- **Unset changes nothing**, except a warning at boot when the bot is in more than one server.
- **If the bot is not in every listed server, it leaves none at startup.** That id may be a typo for
  a server it would leave, and leaving cannot be undone from the bot. It logs an error naming the id
  and ignores the unlisted servers all the same.
- `guildwright doctor` prints the servers the bot serves, or notes that the list is not set.
- BREAKING: `template/.env.example` documents `DISCORD_ALLOWED_GUILD_IDS`, `template/README.md` says
  who can grant `builder.approve`, and `template/AGENTS.md` documents `grantableBy`.

### Discord ids stay out of GitHub

- **BREAKING: everybody who stored a credential runs `/credentials set` once more**, and
  `/credentials model` if they had chosen a default. GitHub cannot copy a stored credential. Until
  then their requests are filed as if they had none. With `requireOwnCredentials` off, their builds run
  on the shared `ai-agent` credential in the meantime, so the operator pays.
- **A person's GitHub environment now has a random name**, `user-` plus 32 hex characters, instead
  of `user-<discord id>`. Anybody who can read the repository can list environment names, and every
  build log prints one, so on a public repository the old name showed whose Discord account was
  behind each build. Only the bot's database knows whose environment it is
  (core migration `0004_user_environments.sql`), so back it up.
- **`/credentials set` and `/credentials clear` delete the old environment** of the person who runs
  them. Old build logs and deployment records keep the old name until you delete them.
- The approval MAC is unchanged. It signs the environment name, whatever that is.
- BREAKING: `BuildsPort.environmentFor`, `SecretsPort.environmentFor` and
  `SecretsPort.deleteOldEnvironment` are new required methods. `buildEnvironmentName` and
  `userEnvironmentName` are gone, and `actionsToken.buildEnvironment` takes an environment name.
- BREAKING: `template/.github/workflows/agent-implement-request.yml` accepts only the new names, and
  a comment in `template/.github/scripts/verify_approval.py` changed. Run
  `guildwright template apply` in each module repository.

### Upgrading

1. From the `DISCORD_OWNER_ID` account, run `/access list` in each server that builds, and
   `/access grant` again, to a user, for every approver marked `(ignored)`. The owner has to be a
   member of a server to do this.
2. Read the boot log for `/repo use` links that no longer count, and run `/repo use` again from the
   `DISCORD_OWNER_ID` account in each of those servers. Until then nothing can be built from them.
   Requests filed before that stay in the repository they were filed in, even if you link the server
   to another one. The approval card names it: reject the ones you do not want built there.
3. Requests that were approved but not yet dispatched, and whose approver or `/repo use` link no
   longer counts, come back as new approval cards. So does one that `/request retry` put in the queue before the upgrade,
   because it has no approver on record. Approve or reject them.
4. Set `DISCORD_ALLOWED_GUILD_IDS` to every server you mean to serve, including those you linked with
   `/repo use`, and restart (`docs/SETUP.md` section 3). List only servers the bot is in.
5. Merge the `guildwright template apply` result and restart the bot together, with no build running.
   In between, builds are refused as drifted.
6. Ask everybody who had stored a credential to run `/credentials set` again. Then delete any
   `user-<discord id>` environment that is left (repository Settings, Environments).

## 4.0.0-beta.1

Beta for 4.0.0, published under the npm `next` tag; `latest` stays on 3.0.0. Later betas may break
this one: expect to run `guildwright template apply` again on each upgrade.

### Requesters choose the model that builds their request

- **The default is now Sonnet 5.6** (`claude-sonnet-5-6`), up from Sonnet 5.5, at the same price.
- **`/request new model:`** picks `sonnet`, `opus` (Opus 5.6) or `haiku` (Haiku 5.5, cheap, may
  fail) for one request. **`/credentials model`** sets your own default in a server. It is kept as a
  plain variable in your GitHub environment, next to your credential, and `/credentials clear`
  removes it. `/credentials status` shows it.
- **The approval card names the model**, so an approver and a sponsor see it before they click. A
  retry or a revision keeps it. A request filed before the upgrade builds on the default.
- **The approval covers the model.** It is part of the signed tuple, and the workflow accepts only
  the ids in its own list, so an approved run cannot be moved to a dearer model.
- **The workflow installs Claude Code 2.1.358 itself.** Sonnet 5.6 and Opus 5.6 need 2.1.354 or
  later, and the pinned `claude-code-action` installs 2.1.258.
- BREAKING: the workflow has a new required input, `model`.
- BREAKING: the approval MAC is `v3` and covers the model between the environment name and the issue
  time. `BuildsPort.signApproval` takes `model`.
- BREAKING: `BuildsPort.defaultModel`, `SecretsPort.setDefaultModel` and `SecretsPort.defaultModel`
  are new required methods.
- BREAKING: `template/.github/workflows/agent-implement-request.yml` and
  `template/.github/scripts/verify_approval.py` changed. A module repository must run
  `guildwright template apply` after upgrading, or the per-dispatch gate check refuses builds as
  drifted.

### Upgrading

1. In each module repository: upgrade the engine, run `npx guildwright template apply`, and merge the
   result to the branch builds run from.
2. Restart the bot. Builder migration `0008_model.sql` runs by itself. No new GitHub permission.

## 3.0.0

Two security fixes. Both need an operator step on upgrade; see "Upgrading" at the end of this entry.

### Builds start only in servers the operator allowed

- **A server may build when** its id is in the new `BUILDER_GUILD_IDS`, or it is
  `DISCORD_DEV_GUILD_ID`, or its `/repo use` link was made by the `DISCORD_OWNER_ID` account.
  Permissions are per server and a server manager can grant themselves `builder.approve`, so
  before this a bot added to someone else's server could be made to build in the operator's
  default repository.
- **A `/repo use` link made by anyone else does not count.** It still chooses the repository.
  Links did not record their author before; core migration `0003_repo_link_author.sql` fills it
  in from the audit log, and a link with no matching audit row is not trusted.
- **Refused in other servers:** `/request new`, `/request retry`, `/request revise`, Sponsor,
  Approve and `/credentials set`. The dispatch job checks again before spending anything, and a
  request approved earlier in such a server ends as failed with the message below. Reject,
  `/request cancel`, withdrawing a sponsorship, `/credentials status` and `clear`, polling a
  running build, and every other module work everywhere.
- **The refusal says what to set:** "Builds are not turned on for this server. Ask the bot
  operator to add `<server id>` to BUILDER_GUILD_IDS and restart the bot, or to run /repo use in
  this server themselves." `/repo show`, `/repo use` and `/repo clear` say when builds are off,
  `guildwright doctor` prints the allowed ids, and boot warns when none are set.
- BREAKING: `ReposPort.builderAccess(guildId)` is a new required method, `repoTargetValue` takes
  a second argument, and `createReposPort` allows no server unless it is given `builderAccess`.
- BREAKING: `template/.env.example` documents `BUILDER_GUILD_IDS`.

### The agent workflow catches a push outside the agent's branch

- **New step, `Record the refs the agent must not move`**, before the agent runs. Afterwards the
  gate fails the run if the base branch, or any other branch or tag, was moved, added or deleted.
  Before this, a run whose agent pushed somewhere other than `agent/req-<id>` passed with
  "nothing to check". The run report says what moved (`ref_tamper`). This detects the push; it
  does not prevent it. Prevention is branch protection.
- **The path gates see renames and non-ASCII names.** They list with
  `git diff --no-renames --name-only -z` and match with `grep -z`. A file moved out of
  `.github/`, or one with a non-ASCII name, used to slip past.
- **The gate no longer runs `git` with the job's token inside the agent's working tree.** It
  uses a fresh empty repository with global and system git config turned off.
- The "Building" card labels the new step "Preparing the agent's sandbox".
- BREAKING: `template/.github/workflows/agent-implement-request.yml` and
  `template/.github/workflows/ci.yml` changed. A module repository must run
  `guildwright template apply` after upgrading, or the per-dispatch gate check refuses builds as
  drifted.

### Upgrading

1. Set `BUILDER_GUILD_IDS` in the bot's `.env` to the ids of the servers that may build,
   comma-separated (`docs/SETUP.md` section 3). Without it, builds are refused in every server
   that is neither `DISCORD_DEV_GUILD_ID` nor linked with `/repo use` by the owner.
2. Turn off "Public Bot" in the Discord Developer Portal unless you mean to run a public bot.
3. In each module repository: upgrade the engine and run `npx guildwright template apply`
   (`docs/SETUP.md` section 10), then rebuild and restart the bot.

## 2.2.0

### Sponsored builds

- **A request is filed even when its requester has no build credentials.** Its approval card says
  "Paid by: Nobody yet - this needs a sponsor" and carries a **Sponsor** button. Anyone with a
  stored credential, the requester included once they run `/credentials set`, clicks it to pay for
  the build from their own environment; the same button withdraws.
- **Approve is refused while nobody can pay**, and the sponsor cannot approve the build they pay
  for (unless `allowSelfApproval`). A requester who cleared their credential after filing gets the
  card redrawn with Sponsor instead of an approval.
- **At dispatch the payer is the sponsor, else the requester**, and that environment name is what
  the approval MAC signs. The workflow and `verify_approval.py` are unchanged.
- **Every re-arm clears the sponsor**: a retry is paid by the requester if they can, and otherwise
  goes back to an approval card that asks for a new sponsor; a revision and an expired request put
  back likewise. Nobody's bill grows from a click made for an earlier build.
- Builder migration `0007_sponsors.sql` (`sponsor_id`, `needs_sponsor`, and the approval card's
  content so a Sponsor click can redraw it). `/request retry` re-approval cards now show the
  original excerpt instead of none.

## 2.1.0

### Live progress on the "Building" card

- **The card says which step the build is on**, e.g. "Step 14 of 24: Agent is writing code
  (started 4 minutes ago)". Step names are mapped to plain labels in
  `src/modules/builder/progress.ts`; the elapsed time is a Discord timestamp, so the client keeps
  it current and the card is redrawn **only when the step changes**.
- **The pull request is linked on the card as soon as the agent opens it**, before the run ends.
  It is looked for only from the agent's step on. A revision's card says "Building revision k"
  and links its PR from the start.
- New optional `BuildsPort.runProgress` (`GET /actions/runs/{id}/jobs`, the same `actions: read`
  the poll already uses) and `RunProgress`; `mdTimestamp` in `#core/text`. Optional, so no other
  port implementation breaks. Progress is cosmetic: a failed read or edit never touches the build.

## 2.0.0

Identical in behaviour to `2.0.0-rc.0`, which ran in production first: a new request and a `/request revise` of it were built end to end, and the revision landed on the same pull request.

### `/request revise`: iterate on an open pull request from Discord

- **`/request revise id:<id> feedback:<text>`** sends feedback on the pull request a request opened
  back to the agent. The feedback is appended to the issue body as a fenced `## Revision <k>`
  section (`buildRevisionSection`, same nonce as the issue), goes back to `awaiting_approval` on a
  new card, and once approved the workflow checks out the existing `agent/req-<id>` branch and
  pushes to the open pull request instead of opening another. Requester only; bounded by
  `modules.builder.maxRevisions` (default 3); every cap and the credential gate apply. A
  rejected, expired or cancelled revision returns the request to `pr_open` and never closes the
  issue. A revision whose pull request closed meanwhile is dropped before dispatch.
- **The mode is bound by the approval MAC, not a dispatch input.** The workflow reads it from the
  `<!-- build-revision v1 nonce=<nonce> revision=<k> -->` marker in the MAC-bound body; the
  approval tuple (`v2`) and `verify_approval.py` are unchanged. The stray-nonce check admits
  exactly that one extra line shape.
- **The run report gains `pushed`** (did the branch head move during the run), computed by the
  workflow from two SHAs it read itself. A revision's ending is judged on it.
- Builder migration `0006_revisions.sql` (`revision_count`).
- BREAKING: `IssuesPort.appendRevision`, `PrRef.isOpen` and `RunReport.pushed` are new required
  members, so any other implementation of those ports must add them.
- BREAKING: `template/.github/workflows/agent-implement-request.yml` changed (a new
  `Read the approved request` step; the nonce checks moved there from the compose step). A module
  repository must run `guildwright template apply` after upgrading, or the per-dispatch gate check
  refuses builds as drifted. That check compares the repository's gate files with the engine's
  own copies in both directions, so the engine and the module repository's `.github/` are
  upgraded together.

## 1.0.0

The first published version. Before it, the engine, the product modules and one operator's
deployment lived in a single private repository and were never released; this version splits
them (RFC-001, `docs/RFC-001-public-core-private-modules.md`). The engine is the public npm
package `guildwright`; each group runs its own bot from its own private module repository, made
from the template this package ships. One bot instance serves one trust domain.

The "BREAKING" entries below are measured against that unreleased single-repository engine
(`0.1.0`), so they matter to anyone moving an install or a module across (`docs/SETUP.md`
section 11), not to a first install.

### Phase 0: the approval gate and the prompt fence

- **Single-use, expiring approvals.** The approval MAC is v2: it signs the request id, a
  per-approval `approval_id`, the issue number, the issue body's sha256, the paying environment,
  `approval_issued_at` and the repository. The workflow consumes each approval once (a run-list
  scan keyed on run names, then an atomic `refs/approvals/<id>` ref) and refuses one older than
  `APPROVAL_MAX_AGE_SECONDS` (repository variable, default 900) measured against the run's
  creation. Every retry mints a fresh id. A re-dispatch refused as a replay adopts the earlier
  run. Builder migration `0004_approval_id.sql`.
- **Nonce-delimited prompt fence.** The agent's prompt wraps the user's text in a tag named by the
  per-issue nonce the bot minted, and the workflow refuses an issue with no nonce marker, a stray
  nonce, or the nonce in its title.
- BREAKING: the workflow requires the `approval_id` and `approval_issued_at` inputs. A bot and a
  workflow from different sides of this change cannot dispatch to each other.

### Phase 1: package, template, GitHub App

- **Config-driven discovery and a boot import scan** (1.1). `MODULE_DIRS` (default
  `./src/modules`) names the module directories, scanned after the built-in root, de-duplicated by
  real path; a directory named explicitly that does not exist stops the boot. `MODULES_BUILTIN`
  (default `true`). A module whose source imports a banned specifier (`discord.js`, `octokit`,
  `node:fs`, `node:child_process`, `#adapters/*` and the rest of `AGENTS.md` rule 1) is quarantined
  before it is imported. The scan is textual and bypassable, and says so.
- **Build and exports** (1.2). The package ships compiled `dist/` (Node will not strip types under
  `node_modules`), `src/core` for reading, and the template. `exports`: `./core/*`, `./testing/*`,
  `./events`, `./main`, `./loader`, `./tsconfig.module-repo.json`. The checkout runs source through
  the `source` condition. `zod` is a peer dependency at an exact version. A second copy of the
  engine, or of `zod`, refuses to start.
- **Conventions as a package** (1.3). `registerConventionTests` in `guildwright/testing/conventions`
  runs the same import wall, extension rules, clock and collector bans, disclosure assertions and
  workflow pins in the engine and in every module repository, with the same failure sentences.
- **The CLI** (1.4), bin `guildwright`: `start`, `doctor [--offline]`, `invite-url`, `scaffold`,
  `init [--existing]`, `template check|apply`, `gc-approvals`.
- **The module-repository template** (1.5): `template/`, written by `guildwright init` and published
  as the template repository. `tags` moved there as the worked example, byte for byte
  (its migration keeps its ledger checksum). `template/AGENTS.md` is generated from the engine's
  with fixed substitutions; `template/MANIFEST.json` records the sha256 of every gated file.
- **GitHub App authentication** (1.6), beside the PAT. `GITHUB_APP_ID` plus exactly one of
  `GITHUB_APP_PRIVATE_KEY_FILE` / `GITHUB_APP_PRIVATE_KEY`, optional `GITHUB_APP_INSTALLATION_ID`;
  exactly one of the two modes, or the boot refuses. The App's nine permissions are checked at boot,
  an installation on all repositories is refused, and an uninstalled App is named as such. Tokens
  come from the App bundled in `octokit`; no dependency was added. A PAT logs a warning.
- **Containment preflight** (1.7). The bot refuses to start when the target repository is public
  (unless `ALLOW_PUBLIC_TARGET_REPO=true`), when the `APPROVAL_HMAC_KEY` repository secret is
  missing, when the grant cannot read repository secrets (**`Secrets: read` is now required, on a
  PAT too**), when environments cannot be listed with `requireOwnCredentials` on, and when
  `ai-agent` is missing or empty with it off. Before every dispatch the three gate files at the
  dispatch ref are compared with the installed engine's template; any drift disables builds, with
  no override, until `guildwright template apply` is merged. Transient GitHub failures warn and
  leave builds off until a later check passes.
- BREAKING: `BuildsPort.dispatch()` no longer takes `workflowFile` or `ref`, and
  `BuildsPort.runsSince()` no longer takes a workflow file: the adapter is bound to
  `GITHUB_WORKFLOW_FILE` and `GITHUB_REF`. `BuildsPort` gains `verifyGates()` and `readiness()`,
  and `dispatch()` refuses unless the last `verifyGates()` passed.
- BREAKING: `VersionPort.current()` returns `BuildInfo` with two identities, `engine` (the package)
  and `repo` (the module repository the bot was started in, with its git sha), plus `node`.
  `VersionPort` gains `githubAuth()`, rendered by `describeGithubAuth`.
- BREAKING: `MODULES_JSON.builder.ref` and `.workflowFile` are removed; they are ignored with a
  boot warning.
- BREAKING: `tags` is no longer a built-in module. A repository keeps `/tag` by keeping
  `src/modules/tags/`.

### Phase 2: several repositories

- **The repository set** (2.1). `GITHUB_REPOS_JSON` configures several repositories; without it
  `GITHUB_OWNER`/`GITHUB_REPO` (with `GITHUB_REF`, `GITHUB_WORKFLOW_FILE`,
  `GITHUB_APP_INSTALLATION_ID`) are a one-repository set keyed `default`, so an existing
  configuration is unchanged. One adapter and one installation per repository; every boot check
  runs for each.
- **Guild routing** (2.2). The built-in `repos` module: `/repo use`, `/repo show`, `/repo clear`,
  with the new permission keys `repos.manage` (fallback `nobody`) and `repos.view` (fallback
  `guild-admin`). Each request records the repository it was filed in, and a re-link never moves a
  build. Builder migration `0005_repo_key.sql`.
- **Credentials per repository** (2.3). `/credentials set` stores into the server's repository, or
  the `repo:` named in a DM; `status` lists every repository in a DM; `clear everywhere:`.
- **Per-repository caps** (2.4). `modules.builder.maxConcurrentPerRepo` (default 2) bounds builds
  dispatched at once in one repository; `dailyRunCap` and its drift report apply per repository.
- BREAKING: `PortRegistry.issues`, `.builds` and `.secrets` are `RepoScoped<T>`: a module calls
  `ctx.ports.builds.at(repo)` with a `RepoRef` from the new `repos` capability
  (`ReposPort`: `all`, `resolve`, `byKey`, `target`, `activity`).
- BREAKING: `SettingsPort` gains `clear()`; `ModuleHandle` gains the optional `repoActivity`.

### The name, and this release (1.8)

- The product is **Guildwright**, applied to every surface at once: the npm package and its bin
  are `guildwright`; the GitHub user agent is `guildwright`; every log line carries
  `service: "guildwright"`; every refusal to start begins `guildwright cannot start:`; the engine
  guard is `Symbol.for('guildwright.engine')`; the template depends on `guildwright` and every
  generated command is `npx guildwright ...`. Environment variable names and `#core/*` are
  unchanged.
- BREAKING: log filters and alerts on `service: "discord-bot"` or `discord-bot cannot start:` must
  be updated.
- The agent's prompt no longer names engine-only paths, so the one workflow file is correct in the
  engine and in every module repository.
- Documentation for the App and module-repository world: `docs/SETUP.md` (including moving an
  existing install), `docs/ARCHITECTURE.md` sections 10 and 11, this file.
- `publish.yml` publishes with npm provenance and then pushes the generated template, lockfile
  included, to the template repository. It runs only by hand, and does nothing without its secrets.
