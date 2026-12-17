# AGENTS.md

Instructions for coding agents working in this repository. Humans should start with
[CONTRIBUTING.md](CONTRIBUTING.md); this file follows it and adds the rules agents tend to miss.
If the two ever disagree, the repository's actual scripts and history win; fix the docs in the same change.

## What this project is

**Feishu Notify** is a community plugin for [Orca](https://github.com/stablyai/orca). It sends
reminders to the user's own Feishu / Lark account (plain card, in-app urgent, phone urgent) and lets
the user answer Orca **Needs you** items from Feishu. The repository is **public** on GitHub and is
installed by end users with `orca plugin install NeoAgentman/orca-feishu-notify`.

How it runs inside Orca (see `orca-plugin.json`, manifest v2):

| Manifest field | Value | Meaning |
|---|---|---|
| `id` | `feishu-notify` | Plugin id. Never change it. |
| `execution` | `trusted-worker` | `main` runs in a separate Node.js process on the Orca host |
| `main` | `src/worker.ts` | Worker entry: builds the context, wires services, registers panel handlers |
| `contributes.events` | `agent.status.changed` | Only wakes the worker in the background; the handler ignores the event |
| `contributes.panels[0].entry` | `src/panel/index.ts` | HTML side panel (Records, Settings, setup guide) |
| `contributes.settings` | `outboxDir`, `scanIntervalSeconds`, `retentionDays`, `needsYouEnabled`, `needsYouBotName` (legacy), `needsYouIntervalSeconds`, `needsYouHoldWhenActive`, `needsYouActiveIdleMinutes`, `needsYouHoldMaxMinutes`, `replyEnabled`, `language` | User settings; keys are persisted |
| `capabilities` | `secrets:own`, `storage:own`, `settings:own`, `notifications:show`, `agent:read` | Everything the plugin may do; adding one changes what users must approve |
| `engines.orca` | `>=1.4.246` | Minimum Orca version |

The plugin ships as plain TypeScript with **no runtime dependencies**; Orca runs the `.ts` sources directly.
Orca installs the newest `vX.Y.Z` tag of the repository (else the default branch), so **every
committed, tracked file is part of what users install**.

## Repository layout

```
orca-plugin.json         Plugin manifest (id, entry points, settings, capabilities, version)
bin/notify.ts            Standalone CLI that writes a reminder JSON file into the outbox (plain Node)
src/worker.ts            Worker entry: wires services together
src/worker/              Shared worker context, settings normalisation, deliveries, panel request handlers
src/feishu/              Feishu/Lark HTTP client, WebSocket long connection, QR app registration
src/outbox/              Outbox scan, file watch, archive cleanup, settings input parsing
src/needs-you/           Orca CLI wrapper, Needs you cards, poller, reply handling, presence check (macOS)
src/onboarding/          First-run guide state, setup checks (verifier), skill installer and updater, CLI copy to ~/.feishu-notify/bin
src/panel/               HTML panel: Records, Settings, setup guide, panel <-> worker requests
src/i18n/                English (en.ts) and Chinese (zh.ts) message tables
src/shared/              Types shared by worker and panel (protocol.ts), version.ts, Feishu scope lists, route helpers (routes.ts), line diff (diff.ts)
src/store/               Plugin storage helpers: history, reply history, card map, dedupe, storage/secret keys
skills/feishu-notify/    Agent skill (SKILL.md, rules.template.md) the guide installs into Orca bots
scripts/check-repo.mjs   Repo checks that need neither Orca nor network (run in CI)
scripts/screenshots/     Screenshot harness: demo worker with a fake Feishu backend
docs/images/             README screenshots, generated from demo data only
.github/                 CI workflow, issue and pull request templates
```

Tests live next to the module they cover (`foo.ts` -> `foo.test.ts`) and run in Orca's test harness.

## Environment and commands

Requirements: the Orca desktop app 1.4.246+ with the `orca` CLI on `PATH`, and Node.js 24
(22.18+ also works for the CLI and scripts).

```sh
npm ci                  # dev dependencies only (typescript, @types/node)
npm run types           # writes .orca/types (git-ignored) from the local Orca install; needed by typecheck
npm run typecheck       # strict tsc over src/ + scripts/screenshots/*.ts, then bin/
npm test                # orca plugin test . -- all src/**/*.test.ts
npm run validate        # orca plugin validate . && orca plugin check .
npm run check:repo      # versions match, personal-data scan, zh/en message keys match
npm run ci              # what GitHub Actions runs: check:repo + typecheck:cli
node bin/notify.ts --help   # CI smoke test of the CLI
```

GitHub Actions (`.github/workflows/ci.yml`) runs only `check:repo`, `typecheck:cli` and the CLI
smoke test, because runners have no Orca CLI. **`npm run typecheck`, `npm test` and `npm run validate`
must be run locally**, and their results reported.

Loading the working copy into Orca as a development plugin:

```sh
orca plugin dev load . --json          # first run fails with an approval request;
                                       # rerun with --approve <fingerprint> from the error output
orca plugin dev reload . --json        # after each change
orca plugin logs local.feishu-notify   # recent worker log lines (dev-loaded plugin key)
orca plugin dev unload .               # remove the development folder again
```

Notes for agents:

- `dev load`, `dev reload` and `npm run screenshots` act on the user's running Orca. Only run them
  when the user asked you to, and never approve capabilities on the user's behalf.
- `orca plugin inspect .` hashes the whole working tree, including git-ignored folders, so with
  `node_modules/` present it fails with `symlink not allowed in plugin content`. To see what would
  actually be published, use `orca plugin release-entry .` (hashes the committed `HEAD`), or extract
  `git archive HEAD` into a temporary folder and run `orca plugin inspect` on that.
- Never edit `.orca/types/`; regenerate it with `npm run types`.

## Code conventions

- **TypeScript first.** All new code (plugin, CLI, scripts, tests) is TypeScript. Use JavaScript only
  when TypeScript cannot do the job, and say why in a comment at the top of the file. The existing
  `scripts/*.mjs` files are repo tooling; do not add new `.mjs` files without that justification.
- **No linter or formatter is configured** (no ESLint/Prettier). Do not add one or invent
  `npm run lint`. The gate is strict `tsc` with `noUnusedLocals`, `noUnusedParameters`,
  `noFallthroughCasesInSwitch` and `noImplicitOverride`. Match the existing style by hand:
  2-space indent, single quotes, no semicolons, `import type` for type-only imports, `node:` prefix
  for built-ins. Plugin sources import siblings without file extensions. `bin/notify.ts` runs on
  plain Node with type stripping, and `tsconfig.cli.json` sets `allowImportingTsExtensions`.
- Each module starts with a short comment that says what it does. Keep comments in English.
- **No runtime dependencies.** Keep dev dependencies minimal.
- **Every user-facing string goes through i18n.** Add each key to both `src/i18n/en.ts` and
  `src/i18n/zh.ts`; `check:repo` fails when the key sets differ.
- **Never rename persisted identifiers**: the plugin `id`, storage keys and secret keys
  (`src/store/store.ts`), manifest setting keys, and the card action kind `feishu_notify_answer`.
  Existing installs read them.
- The panel <-> worker request/event contract is typed in `src/shared/protocol.ts`; change both
  sides together.
- Outside code is injected (`WorkerTestOverrides` in `src/worker.ts`: fetch, WebSocket, clock,
  Orca CLI, file watch), so tests never hit the network or a real Orca. Keep it that way, and add or
  update the `*.test.ts` next to the module you change.
- The worker must run on macOS, Linux and Windows: use `node:path`/`node:os`, never hard-coded
  separators or home paths.

## Commits

- **Atomic commits**: one logical change per commit, and every commit passes the checks on its own,
  so any commit can be reverted cleanly. Do not mix refactors, features and docs in one commit.
- Messages follow the repository's [Conventional Commits](https://www.conventionalcommits.org/)
  style, in English, imperative, lower-case after the prefix, no trailing period:
  `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`, optionally with a scope such as
  `feat(panel):`, `fix(panel):`, `feat(onboarding):`, `docs(skill):`, `chore(github):`, `chore(demo):`.
- Add a line under `## [Unreleased]` in `CHANGELOG.md` for user-visible changes, in the same commit.
- Commit locally. **Do not push, tag or open pull requests unless the user explicitly asks.**

## Releasing

Follow what the last release (`chore(release): 0.3.0`) did. Only do this when the user asks for a release.

1. Set the new version everywhere it appears:
   - `orca-plugin.json` `version`
   - `package.json` `version`, and both `version` fields in `package-lock.json`
   - `src/shared/version.ts` `PLUGIN_VERSION`
   - the version line near the top of `README.md` and `README.zh-CN.md`
   - the supported-version line in `SECURITY.md` (when the minor version changes)
   - the version `placeholder` in `.github/ISSUE_TEMPLATE/bug_report.yml`
2. In `CHANGELOG.md`, move the `Unreleased` notes under `## [X.Y.Z] - YYYY-MM-DD`, leave an empty
   `## [Unreleased]`, and update the compare/tag links at the bottom.
3. Run every check in the checklist below.
4. Commit as `chore(release): X.Y.Z` (pre-releases have used `chore: release X.Y.Z-beta.N`).
5. Create an annotated tag on that commit: `git tag -a vX.Y.Z -m "Feishu Notify X.Y.Z"`.
6. Pushing the tag publishes the release (Orca installs the newest `vX.Y.Z` tag). Push only with the
   owner's explicit approval. `orca plugin release-entry .` prints the catalog entry if one is needed.

## Security and privacy

The repository is public and every tracked file is shipped to users. Never commit:

- local paths that contain a user name (write `~`, `<home>` or `<plugin-dir>` instead), machine names,
  real names, e-mail addresses or account names;
- Orca bot names from a real setup (use placeholders such as `Assistant`);
- App IDs, App Secrets, tokens, open_ids, chat or message ids, QR login URLs, or any other Feishu/Lark
  credential. Use obviously fake values: `cli_demo...`, `ou_demo...`, `cli_test...`, `ou_me`;
- `.env` or `*.local.json` files (both are git-ignored; keep it that way).

`npm run check:repo` scans the repository's text files (`.ts`, `.mjs`, `.js`, `.json`, `.md`, `.yml`,
`.txt`) for home paths and real-looking Feishu ids, but it cannot catch names, bot names or secrets
in other shapes; review your diff as well. Screenshots come only from `npm run screenshots`
(demo data, placeholder QR code); open every image before committing it.

Runtime rules:

- **Logs** may contain reminder titles, bot names, outbox file names/paths and delivery status. They
  must never contain message bodies, reply text, App Secrets, tokens or other credentials. Where an
  App ID has to be shown, mask it with `maskAppId` (`src/feishu/client.ts`). If you change what is logged, update the log descriptions in `SECURITY.md`,
  `README.md` and `README.zh-CN.md` in the same commit.
- Secrets live only in Orca secret storage (`secrets:own`); the App Secret is never sent to the panel.
- Only the owner's `open_id` may answer; card payloads carry identifiers only, never answer text.
  Do not weaken these checks.
- The plugin talks only to the Feishu / Lark Open Platform. No telemetry, no new hosts without
  updating `SECURITY.md`.
- Do not add a capability to the manifest without a clear need; it changes what every user must approve.

## Documentation

- `README.md` and `README.zh-CN.md` describe the same thing; change them together.
- Keep `CONTRIBUTING.md`, `SECURITY.md` and this file in sync with the scripts and behaviour they describe.
- `skills/feishu-notify/` is installed into users' bots; keep it generic, bilingual, and free of local paths.

## Checklist after every change

1. `npm run typecheck` passes (run `npm run types` first on a fresh checkout).
2. `npm test` passes, with tests added or updated for the behaviour you changed.
3. `npm run validate` passes.
4. `npm run check:repo` passes (steps 1 and 4 together cover everything `npm run ci` runs).
5. If `bin/notify.ts` changed: `node bin/notify.ts --help` still works.
6. User-facing strings exist in both `src/i18n/en.ts` and `src/i18n/zh.ts`.
7. Persisted identifiers are unchanged; manifest capabilities are unchanged unless intended.
8. No secrets, real ids, names or local paths in the diff, logs, tests or screenshots.
9. `CHANGELOG.md` `Unreleased` updated for user-visible changes; both READMEs updated if behaviour changed.
10. If you could, reload in Orca (`orca plugin dev reload . --json`) and check the change; otherwise say it was not tried in Orca.
11. Each commit is atomic, uses the commit style above, and nothing was pushed without approval.
