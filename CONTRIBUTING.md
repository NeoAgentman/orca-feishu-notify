# Contributing

Thanks for helping with Feishu Notify. Bug reports, fixes and small focused features are all welcome.

## Development setup

You need:

- [Orca](https://github.com/stablyai/orca) 1.4.246 or newer, with the `orca` CLI on your `PATH`.
- Node.js 24 (22.18+ also works for the CLI and scripts).

```sh
git clone https://github.com/NeoAgentman/orca-feishu-notify.git
cd orca-feishu-notify
npm ci                # dev dependencies only: typescript, @types/node
npm run types         # generates .orca/types (gitignored) from your Orca install
```

Load the working copy into Orca:

```sh
orca plugin dev load . --json
orca plugin dev reload . --json   # after each change
```

The first `dev load` fails with an approval request; rerun it with `--approve <fingerprint>` using the fingerprint from the error output.

## Checks

Run all of these before opening a pull request:

| Command | What it does |
|---|---|
| `npm run typecheck` | Strict `tsc` over `src/`, `scripts/` and `bin/` (needs `npm run types` first) |
| `npm test` | `orca plugin test .` — the unit and worker tests (`src/**/*.test.ts`) |
| `npm run validate` | `orca plugin validate .` and `orca plugin check .` |
| `npm run check:repo` | Version match (manifest, `package.json`, CHANGELOG), personal-data scan, matching zh/en message keys |
| `npm run ci` | What GitHub Actions runs |

### What CI can and cannot run

GitHub Actions runs `npm run check:repo`, `npm run typecheck:cli` and a smoke test of `bin/notify.ts`. The plugin's own typecheck and tests need the Orca CLI (`orca plugin types`, `orca plugin test`), which is not available on CI runners, so **run `npm run typecheck`, `npm test` and `npm run validate` locally** and say in your pull request that they pass.

## Project layout

```
bin/notify.ts            CLI that writes a reminder into the outbox
src/worker.ts            Worker entry: wires services together
src/worker/              Settings, deliveries, panel request handlers
src/feishu/              Feishu/Lark HTTP client, WebSocket long connection, QR app registration
src/outbox/              Outbox scan, file watch, cleanup
src/needs-you/           Orca CLI wrapper, Needs you cards, poller, reply handling
src/onboarding/          First-run guide state, setup checks, skill installer
src/panel/               HTML panel (Records, Settings, setup guide)
src/i18n/                English and Chinese strings
src/shared/              Types shared by worker and panel, version, Feishu scope lists, route helpers
src/store/               Plugin storage helpers
skills/feishu-notify/    Agent skill installed into Orca bots
scripts/                 Repo checks and the screenshot harness
```

Tests live next to the module they cover (`foo.ts` → `foo.test.ts`).

## Guidelines

- **No runtime dependencies.** The plugin ships as plain TypeScript. Dev dependencies should stay minimal.
- **Every user-facing string goes through i18n.** Add the key to both `src/i18n/en.ts` and `src/i18n/zh.ts`; `check:repo` fails if they differ.
- **Do not rename persisted identifiers.** Storage keys, secret keys, manifest setting keys and the card action kind (`feishu_notify_answer`) are read from existing installs.
- **Never log message bodies or reply text**, and never put real App IDs, open_ids, tokens, local paths or names in code, tests, fixtures or screenshots. Use obviously fake values such as `cli_demo` and `ou_demo`.
- **Keep commits small** and use [Conventional Commits](https://www.conventionalcommits.org/) style messages in English (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`). Each commit should pass the checks on its own.
- Add an entry under `## [Unreleased]` in `CHANGELOG.md` for user-visible changes.

## Screenshots

The images in `docs/images/` are generated from demo data, never from a real Feishu app:

```sh
npm run screenshots
```

This copies the plugin to a temporary folder as `feishu-notify-demo`, swaps in a fake Feishu backend (`scripts/screenshots/demo-worker.ts`) and a placeholder QR code, captures every guide step plus Records and Settings in English and Chinese, then unloads the demo plugin. It does not touch your real plugin configuration. Open each image before committing it.

## Releasing

1. Bump the version in `orca-plugin.json`, `package.json` and `src/shared/version.ts`.
2. Move the `Unreleased` notes in `CHANGELOG.md` under the new version heading.
3. Run all checks, then tag `vX.Y.Z`.
