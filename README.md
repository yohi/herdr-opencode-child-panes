# herdr-opencode-child-panes

> **Version policy:** package **v1.x** is maintained on the V1 support branch. The v2.x approved profile remains OpenCode **2.3.2** with Herdr **0.9.4**. This Issue #68 candidate branch marks OpenCode **2.5.1** / Herdr **0.9.4** / Protocol **22** `VERIFIED` / `APPROVED` in its fixed catalog, with `defaultEnabled: false`; Human Owner formal adoption is still pending. Runtime acceptance is **PARTIAL**: Child A's normal Idle Close and capacity release passed, while Child B attach and Root/other-Pane preservation are unknown. This candidate is not in `master` or released package **2.2.0**. Do not deploy it to production. See [V2 migration notes](docs/migration-v2.md).

[日本語](README.ja.md)

> [!IMPORTANT]
> **Pane management uses the Native TUI plugin and is not generally production-ready.** The server-plugin entry (`.`, `setupV2`) is **retired**: it no longer subscribes to events, calls Herdr or attaches panes, and only prints a migration warning. Automatic profile selection requires explicit opt-in through `HERDR_CHILD_PANES=true` or `options.childPanes.enabled: true`, plus a fresh authenticated observation of the matching registered local service. Any explicit disable (`HERDR_CHILD_PANES=false` or `options.childPanes.enabled: false`) wins over an opt-in; leaving `HERDR_CHILD_PANES_AUTH_PROFILE` unset is not a stop switch when opted in. An explicit profile remains supported, including the existing OpenCode 2.3.2 path, but invalid explicit values do not fall back to automatic selection. Profile selection alone does not authorize runtime authentication or Herdr operations. The fixed catalog entry for 2.5.1 is approved only in this candidate branch and remains disabled by default. The normal product `./tui` entry runs automatic Idle Close after the configured grace period; the isolated Lab entry remains separate and unshipped. Runtime acceptance is PARTIAL and final adoption is pending. The same-OS-user credential visibility risk remains. This behavior requires an updated plugin artifact; do not use released 2.2.0 or deploy this candidate in production. See [configuration](docs/configuration.md), [operations](docs/operations.md), and [migration guidance](docs/migration-v2.md). Historical sections below are not current setup instructions.

[![CI](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/ci.yml/badge.svg)](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/ci.yml)
[![Release](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/release-control.yml/badge.svg)](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/release-control.yml)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> **Historical overview (inactive):** This package was an [OpenCode](https://opencode.ai) companion plugin that visualized accepted child sessions (subagents) as [Herdr](https://github.com/herdrdev/herdr) panes.

> When an OpenCode session running inside a Herdr pane launched a subagent, the plugin detected it from `session.created`, waited for the first real activity, split the caller pane to the right, and attached the child session with the V2 CLI's `--server` and `--session` options. Additional child panes stacked in the right column. Idle sessions closed their panes automatically, but the child session itself kept running; later work on the same child session could create a new pane attached to that same session. When a child session was deleted, its visualization ended permanently.

## Quick Start (historical/inactive)

### Requirements

- Node.js 20 or later
- `herdr` on your `PATH`
- OpenCode V2.1.4 or later (v2.x package); use the v1.x package for OpenCode V1
- The plugin must run inside a Herdr pane that hosts the OpenCode root session

### Install (historical/inactive)

1. Register the OpenCode agent with Herdr:

   ```sh
   herdr integration install opencode
   ```

2. Build and install the plugin into OpenCode's plugin directory:

   ```sh
   npm run build
   cp -r dist <opencode-plugins-dir>/herdr-opencode-child-panes
   ```

3. Restart OpenCode. The next time a root session inside a Herdr pane spawns a subagent, the plugin creates and attaches a child pane.

## Features (historical/inactive)

- Detects child sessions from OpenCode events, no HTTP API calls required
- Splits the caller pane and attaches children with the V2 CLI
- Stacks multiple child panes in a fixed right-column layout
- Closes idle child panes automatically while keeping the child session alive
- Reopens a pane for the same child session when it resumes work
- Permanently ends visualization when a child session is deleted
- Respects a configurable maximum number of child panes
- Isolates failures so a Herdr CLI error cannot crash OpenCode
- Compatible with sessions dispatched by OMO without a private dependency on OMO

## How It Works (historical/inactive)

The plugin consumes OpenCode events through `@opencode/plugin`'s Promise event subscription and drives the Herdr CLI through a thin adapter. It keeps a small registry of child sessions, splits panes when activity starts, closes panes on idle timeout, and can reopen a pane when the same child session resumes work. For the module map, control flow, and design invariants, see [docs/architecture.md](docs/architecture.md).

## Usage (historical/inactive)

Once the plugin is installed, use OpenCode normally inside a Herdr pane. For example, ask the agent to dispatch a subagent:

```text
Use a subagent to summarize README.md.
```

When the subagent starts, a new pane appears to the right and runs `opencode <directory> --server <server-url> --session <child-session-id>` on OpenCode V2.1.4+. The main pane keeps focus. If the subagent goes idle, its pane closes, but the session itself keeps running. If the same subagent resumes work, the plugin creates a fresh pane attached to the same session. When the subagent is deleted, its visualization ends permanently.

## Configuration (historical/inactive)

Configuration is read from environment variables. Invalid values fall back to defaults instead of throwing.

| Variable | Default | Description |
| --- | --- | --- |
| `HERDR_ENV` | (unset) | Required. Set by Herdr inside the pane. |
| `HERDR_PANE_ID` | (unset) | Required. ID of the pane hosting this OpenCode session. Set by Herdr. |
| `HERDR_CHILD_PANES` | `true` | Master switch. Set to `false`, `0`, or `no` to disable. |
| `HERDR_CHILD_PANES_MAX` | `4` | Maximum number of child panes managed at once. |
| `HERDR_CHILD_PANES_IDLE_MS` | `10000` | Grace period in milliseconds before an idle child pane is closed. |
| `HERDR_CHILD_PANES_DEBUG` | `false` | Set to `true` to enable debug logging. |

For the complete environment variable reference and fallback behavior, see [docs/configuration.md](docs/configuration.md).

## Documentation

| Document | Purpose |
| --- | --- |
| [README.ja.md](README.ja.md) | Japanese translation of this README. |
| [docs/getting-started.md](docs/getting-started.md) | Detailed setup, prerequisites, and first-run verification. |
| [docs/architecture.md](docs/architecture.md) | High-level architecture, module map, and control flow. |
| [docs/configuration.md](docs/configuration.md) | Complete configuration reference. |
| [docs/operations.md](docs/operations.md) | Runbook: idle behavior, capacity limits, failures, troubleshooting. |
| [SPEC.md](SPEC.md) | Normative technical specification (lifecycle, failure semantics, invariants). |
| [AGENTS.md](AGENTS.md) | Repository-specific instructions for AI agents working in this repo. |
| `CONTRIBUTING.md` | Development setup, commit conventions, and issue guidelines. |
| `SECURITY.md` | Supported versions and how to report vulnerabilities. |
| `CHANGELOG.md` | Release history, maintained by release-please. |

## Development

```sh
npm install
npm run lint        # biome check
npm run typecheck   # tsc --noEmit
npm run test        # vitest run
npm run build       # tsup build to dist/
```

## License

[MIT](LICENSE)
