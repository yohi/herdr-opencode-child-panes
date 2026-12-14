# OpenCode V2 Migration / V1 Maintenance

## Native TUI plugin (OpenCode 2.3.2 and 2.5.1 limited use)

**State (2026-12-14):** OpenCode `2.3.2` remains the only formally catalog-approved profile. The fixed `candidate-a-local-service-2.5.1` policy offers a distinct limited-use path for OpenCode `2.5.1`, Herdr `0.9.4`, Protocol `22`, Linux, same host/OS user, registered local service, and explicit opt-in. The 2.5.1 catalog remains `UNVERIFIED` / `NOT_APPROVED`, `defaultEnabled: false`; Runtime acceptance remains `PARTIAL`. Automatic idle close is disabled in this path because Heartbeat continuity and normal idle-close evidence are unknown. This is not formal runtime acceptance. Released `2.2.0` does not contain the change; release and production use remain for a later Owner decision. Older sections below describe retired server-plugin history.

### What changed
- Pane management is done only by the Native TUI plugin (package export `./tui`, plugin id `herdr-opencode-child-panes`). A Root TUI takes the exclusive owner for its root session, answers non-secret launch evidence on a user-only local socket, subscribes to session events and drives the existing pane lifecycle (spawn on first activity, capacity, idle close, reopen, deletion) **only through the owner-fenced Herdr guard**.
- A child pane starts the packaged launcher with a non-secret handoff. The launcher re-checks the Root's evidence, discovers the registered local OpenCode service through its public API, and starts a passive child TUI with `--server` (never `--session`); the child navigates to the existing session through the public router. An attach counts only after the Root accepts the child's completion and holds fresh child evidence. The orchestrator and guarded adapter share one owner-generation capacity ledger: reservations become pane slots on split, and a pane whose attach or close cannot be confirmed remains untouched and occupies capacity.
- Retiring a pane or stopping its Root revokes the Root Launch Registry entry and any cached startup authority. The passive child starts Heartbeats only after its first status publication succeeds; disposal waits for an in-flight Heartbeat before clearing status.
- The server-plugin entry (package export `.`, `setupV2`) is **retired**. It subscribes to nothing, calls nothing and only warns once. Loading both entries cannot double-manage panes, and a Native failure never falls back to the old attach path.

### Current authentication profile catalog

| Profile | Verification | Adoption | Default enabled |
| --- | --- | --- | --- |
| `candidate-a-local-service` | `VERIFIED` | `APPROVED` | `false` |
| `candidate-a-local-service-2.4.2` | `UNVERIFIED` | `NOT_APPROVED` | `false` |
| `candidate-a-local-service-2.5.1` | `UNVERIFIED` | `NOT_APPROVED` | `false` (limited-use opt-in only) |
| `socket-password` | `REJECTED` | `NOT_APPROVED` | — |
| `cli-env-password` | `REJECTED` | `NOT_APPROVED` | — |
| `unauthenticated` | `UNVERIFIED` | `NOT_APPROVED` | — |

The built-in TUI manager preserves the normal `VERIFIED` + `APPROVED` gate. The 2.5.1 candidate is an explicit exception only to the activation policy: it remains unverified and unapproved, and is admitted only when the exact 2.5.1 Profile, `HERDR_CHILD_PANES=true`, and `HERDR_CHILD_PANES_LIMITED_USE=1` are selected. Fresh authentication evidence and every existing ownership, target, replay, executable-attestation, and rollback guard still apply. No configuration can alter catalog policy.

### How to migrate
1. Remove `herdr-opencode-child-panes` from the OpenCode **server** `plugin` list (`options.serverUrl` / `HERDR_CHILD_PANES_SERVER_URL` are no longer read).
2. The package exposes the TUI entry (`./tui`), but loading it is not production enablement; do not use it as a production replacement before technical verification and host acceptance.
3. Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID` and `HERDR_SOCKET_PATH` to the Root TUI. `HERDR_SESSION` is optional for the default session and is normalized internally to `default` when absent; the passive Child also needs Herdr workspace and tab identity. Do not synthesize them outside a Herdr-managed pane. Only variables documented in the current [configuration reference](configuration.md) are consumed; in particular, `HERDR_CHILD_PANES_SERVER_URL` is no longer read.
4. The 2.3.2 Profile remains selected only by explicit `HERDR_CHILD_PANES_AUTH_PROFILE=candidate-a-local-service`. The 2.5.1 limited path additionally requires `HERDR_CHILD_PANES=true` and `HERDR_CHILD_PANES_LIMITED_USE=1`; consult the [configuration reference](configuration.md) and do not use released `2.2.0` for this path.

### Scope and residual risk
- Linux, same host, same OS user, registered local OpenCode service only. Remote, standalone, unauthenticated servers and other platforms are unsupported.
- Candidate A adoption is approved and its Child flow verification is recorded (2026-12-06). Residual-risk notes below that predate the disposition remain part of the acceptance record. The 2026-12-06 RV-05 observation directly found the authorized injected value still present in the Child's Linux `/proc/<pid>/environ` after scrubbing; this is the kernel-visible exec-time environment, not evidence that a later subprocess inherited the value. The earlier same-day interpretation that Bun-runtime scrubbing left no such residue may reflect a measurement error and is superseded by the RV-05 observation. Deleting from `process.env` suppresses inheritance into future child processes but does not rewrite `/proc/<pid>/environ` or erase process memory. The credential risk acceptances R-01–R-04 remain in force. Formal host acceptance is still blocked, so no profile authorizes production credential use.
- Child executable selection (2026-12-06): the credential-carrying launcher no longer spawns a bare PATH command. It selects the kernel-attested executable image (`/proc/<pid>/exe`) of the authenticated service process, re-checks it with a credential-free version probe against the verified service version, spawns exactly that absolute path, and re-binds the spawned image after spawn (mismatch is killed; a failed verification denies the launch with no credential prepared). A wrapper or interpreter image fails the probe and is rejected. The verification-to-spawn window (file substitution TOCTOU) and the `--server` capability of non-service binaries are documented residual risks, not OS-level integrity guarantees.
- Separately accepted under B01: Herdr operation checks are non-atomic (TOCTOU); this does not authorize credential inheritance or profile activation.
- Not accepted by the Owner: nothing outstanding under the current disposition. The non-atomic window between the Root's evidence reply and the launcher start (R-03) is conditionally accepted, bounded by the launch TTL, one-use consumption and revalidation; earlier deferred judgments remain as history in the evidence log.
- Not verified: formal packaged-product host acceptance, the full AC-01–AC-13 matrix, production use of any authentication profile, 2.5.1 independent Heartbeat continuity, normal idle-close reason/registry transition, and whether `server.info().urls[0]` is the trailing-slash canonical URL the handoff requires. The 2.5.1 catalog remains `UNVERIFIED` / `NOT_APPROVED`; earlier isolated runtime evidence does not establish full product acceptance.
- Owner-generation handoff remains fail-closed: normal disposal without authoritative zero-pane shutdown evidence retains the existing Recovery Marker, so takeover is denied if a pane may remain. No cross-generation pane ledger or new persistence was added.
- Remaining legacy code: `createAttachLauncher` and `createHerdrClient` are unused by the product path (a test pins this); they are not a supported attach route.

## Status (2026-10-26)
- Migration branch: `feat/opencode-v2-major-migration`; release is **NOT VERIFIED / NOT APPROVED**.
- V1 fixed base: commit `285ca1918a0d1b63da178de5a3683b4f4de9198b`; maintenance branch: `support/v1.x`, package v1.1.0.
- V2 proposal: package v2.0.0, OpenCode host v2.1.4+, public server Promise API.
- V2.0.x is out of scope. Do not treat schema review or CI PASS as a host integration PASS.
- Guide: https://gist.github.com/yohi/0c3d8edea98d86e7f5c8d6c2d9f93d2d

## Changes
- V1 1.x remains frozen on `support/v1.x`; 2.x default export contains V2 `setup(ctx)` only, with no V1 `server()` or V1 SDK dependency.
- V2 event subscription uses `ctx.event.subscribe({ signal })`, `event.type` + `event.data`, and idempotent setup cleanup.
- `session.created` registers an owned child only; `session.execution.started` / `session.step.started` / text/reasoning/tool-start events count as observed activity. Raw `session.status: busy` never creates a pane.
- V2 `session.status: idle` and deprecated `session.idle` retain grace-close semantics.
- V2 commands use the CLI root command with positional directory, `--server` and `--session`; the V1 `attach` subcommand is no longer present at v2.1.4.
- Server URL: `options.serverUrl` takes precedence over `HERDR_CHILD_PANES_SERVER_URL`; no default-port/server guessing. Without a valid URL, feature is disabled with one constant warning per setup.
- V2 events whose `session.created.data.location.directory` differs from the plugin's loaded directory are not registered; this is a deliberate fail-closed limitation pending cross-location testing.

## Install
For OpenCode V1, pin `@yohi/herdr-opencode-child-panes@1.x` from the maintenance release.
For V2, do not install a 2.x release until acceptance. The host needs `herdr integration install opencode`, `HERDR_ENV`, `HERDR_PANE_ID`, and an explicit `HERDR_CHILD_PANES_SERVER_URL` or plugin option `serverUrl`.

## Blocking host acceptance
1. Confirm actual V2.1.4 installed-package loader accepts the 2.x default `{id, setup}` entrypoint.
2. Confirm the version-pinned V2 CLI launch selects an **existing** child session without silently creating an unrelated session on deletion/race; the CLI's `--session` currently may create a missing session. **STOP publishing** until this is prevented or explicitly accepted with a safe design.
3. Confirm Herdr root `agent_session` attribution and child-pane attach/idle/reopen/delete/focus/capacity behavior on a real v2.1.4 host.
4. Verify malformed events, duplicate status signals, aborted subscription and unload, subprocess failure, URL secret redaction, and unexpected plugin-location conditions.
5. Run `npm run lint && npm run typecheck && npm run test && npm run build` and record SHA256 of the installed package/build and host version.
6. Run regression/loader acceptance for V1 1.18.29 on `support/v1.x`, separately from V2 acceptance.
7. Reconcile Issue #40: it assumes V2.0.10 and old `message.updated` events that do not exist in v2.1.4.

## Explicitly unused migration-guide surfaces
No external OpenCode HTTP client, Effect plugin API, custom tools, providers, credentials, MCP, compaction transformers, native replay serializer, RPC, TUI extension, LSP, or ChatGPT model authorization is implemented in this plugin. Their specific migration test cases remain N/A subject to confirming inventory and absence of indirect dependencies.
