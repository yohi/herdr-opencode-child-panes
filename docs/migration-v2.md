# OpenCode V2 Migration / V1 Maintenance

## Native TUI plugin (OpenCode 2.3.2 and 2.5.1)

**State (2027-01-02):** OpenCode `2.3.2` remains an approved profile. The fixed `candidate-a-local-service-2.5.1` policy is formally adopted as `VERIFIED` / `APPROVED` for OpenCode `2.5.1`, Herdr `0.9.4` and `0.9.5`, and Protocol `22`. It still requires Linux, the same host/OS user, a registered authenticated local service, and `defaultEnabled: false`; explicit opt-in is required for automatic selection. Runtime evidence is limited to the preserved isolated MAX=1 evaluation and its identified artifact. This is not general host acceptance: MAX=2, multiple Child behavior, and packaged-product host acceptance remain unverified. Released `2.2.0` does not contain this policy. Older sections below include historical Issue #68 candidate-state records.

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
| `candidate-a-local-service-2.5.1` | `VERIFIED` for OpenCode `2.5.1` / Herdr `0.9.4` and `0.9.5` / Protocol `22` | `APPROVED` | `false` |
| `socket-password` | `REJECTED` | `NOT_APPROVED` | — |
| `cli-env-password` | `REJECTED` | `NOT_APPROVED` | — |
| `unauthenticated` | `UNVERIFIED` | `NOT_APPROVED` | — |

The built-in TUI manager preserves the fixed-catalog `VERIFIED` + `APPROVED`
gate. The adopted `candidate-a-local-service-2.5.1` profile supports exactly
Herdr `0.9.4` and `0.9.5` with OpenCode `2.5.1` and Protocol `22`; other
versions remain fail-closed. Automatic profile selection requires explicit opt-in through
`HERDR_CHILD_PANES=true` or Boolean `options.childPanes.enabled: true`; an
explicit disable in either source dominates an enable in the other. The
2.3.2 explicit-profile path remains compatible, while 2.5.1 still requires
explicit opt-in. An unset profile does not stop an opted-in Root, and an
invalid explicit profile never falls back to automatic selection. The legacy
`HERDR_CHILD_PANES_LIMITED_USE` selector is not required. A fresh
authenticated observation of the registered service and every existing
ownership, authority, target, replay, executable-attestation, and rollback
guard still apply. No configuration can alter catalog policy. The product
`./tui` entry runs automatic Idle Close after the configured grace period;
`src/lab-tui.ts` remains a separate, unshipped Lab entry.

### Herdr 0.9.5 runtime evaluation (2027-01-02)

This single evaluation-only trial used OpenCode `2.5.1`, Herdr `0.9.5`, and
Protocol `22`. It is scoped to the evaluation policy and artifact, not the final
source/artifact or packaged-product host acceptance.

| Item | Evaluation result |
| --- | --- |
| Build Identity | `sha256:c896b8fa6af5aa78528035881620819ec63668953d0284e87144ce823e022b2e` |
| Evaluation `dist/tui.js` | `sha256:c174824b8986c376a32b7e32d075b055fcbf18f9a611cbff758c09eb3b7ea34b` |
| Trial bounds | `max_children=1`; `trial_count=1`; actual LLM requests `0`; no retry. |
| Smoke CLI | **Exit 1**: `agent_prompt_stalled_after_5000ms_current_status_idle`. This is the 5-second stall heuristic; the CLI did not succeed. |
| One Child lifecycle | **PASS**: registration, split, authority-confirmed attach, heartbeat, completion, normal Idle Close, and capacity release. Root preservation was observed. |
| Not established | MAX=2, multiple Child behavior, unrelated-Pane preservation, and packaged-product host acceptance remain unverified. No host acceptance is claimed. |

### Issue #68 candidate acceptance record (historical)

The one isolated MAX=1 trial used the ordinary product `./tui` entry in the
Runtime Lab. The smoke CLI returned a nonzero `agent_prompt_stalled` result
while waiting for the Root `herdr agent prompt ... --wait` operation. This is
the CLI's stall heuristic, not evidence that the Child failed to complete:
preserved diagnostics independently confirm Child A completion and the
following lifecycle observations. The command was not retried.
Preserved diagnostics independently show Child A registration, confirmed
split, authority-confirmed attach, completion evidence, 10 active Heartbeats,
and a correlated `idle-close-confirmed`, `capacity-released`, and
`idle-reopenable` transition.

| Item | Candidate-branch result |
| --- | --- |
| Child A normal Idle Close and capacity release | **PASS** in the preserved Runtime Instance diagnostics. |
| Child B request / registration / attach | **UNKNOWN**: later spawn/request attempts are visible only as `pending` / `idle-before-registration` and cannot be uniquely attributed to Child B; no distinct Child B registration or attach-success record exists. |
| Root and unrelated-Pane preservation | **UNKNOWN**: the initial Root preflight reported a pane present, but no full before/after Root/Pane snapshot was preserved. |
| MAX=2 Runtime acceptance | **NOT_RUN** in this candidate trial. Earlier PR #72/#73 results remain scoped to their original builds and are not promoted to this build. |
| Real-host formal acceptance | **NOT_RUN**. |
| Final adoption at the time of this historical record | **Pending Human Owner decision**; the later formal policy adoption is recorded above. |

The loaded artifact-tree identity was
`sha256:707c571b84cddd82cc9ec1a30775252f38e419f1c910804bbe5d054b85f5d863`;
the evaluation worktree's `dist/tui.js` SHA-256 was
`d57891afe172eb1dc223e11709e347023d0b36db3d737884ffb939805588c569`.
The identity ties the runtime observations to that evaluated product-entry
artifact, not to `master` or a published build. These MAX=1 observations do not
verify MAX=2, multiple Child acceptance, or packaged-product host acceptance.
No additional Runtime trial is authorized by this record.

The test count is 733 in this branch versus 739 at the PR #73 merge base. The
net reduction of six is accounted for by removing six expanded
`native-management` cases tied to superseded limited-use behavior (two
product-entry cases that expected Idle Close to stay disabled, and four Lab
limited-use opt-in rejection cases), removing the single guarded-mutation test
whose only assertion was the now-obsolete exact limited-use authorization
flag, and adding one Runtime Lab product-entry test. The former Lab success
case was replaced by the product-entry close/reopen case. Existing invalid
authentication evidence, ownership revalidation, captured-profile and startup
authority tests remain; `lab-entry-boundary.test.ts` still pins package
exclusion and the distinct product/Lab entry identities. The change does not
claim the Lab entry's old limited-use flow is part of the approved product
policy.

The required credential remains an operational secret. Same-OS-user visibility
of the Child's exec-time environment through Linux `/proc/<pid>/environ` is a
residual risk; catalog approval in this candidate branch does not accept or
reduce it. Disable by setting `HERDR_CHILD_PANES=false` or Boolean
`options.childPanes.enabled: false`, unsetting
`HERDR_CHILD_PANES_AUTH_PROFILE`, and restarting the Root TUI. Either explicit
disable dominates an enable in the other source. Rollback does not close
existing Child panes; preserve unknown panes and unresolved Recovery Markers.

### How to migrate
1. Remove `herdr-opencode-child-panes` from the OpenCode **server** `plugin` list (`options.serverUrl` / `HERDR_CHILD_PANES_SERVER_URL` are no longer read).
2. The package exposes the TUI entry (`./tui`), but loading it is not production enablement; do not use it as a production replacement before technical verification and host acceptance.
3. Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID` and `HERDR_SOCKET_PATH` to the Root TUI. `HERDR_SESSION` is optional for the default session and is normalized internally to `default` when absent; the passive Child also needs Herdr workspace and tab identity. Do not synthesize them outside a Herdr-managed pane. Only variables documented in the current [configuration reference](configuration.md) are consumed; in particular, `HERDR_CHILD_PANES_SERVER_URL` is no longer read.
4. Explicit profile selection remains supported, including the existing OpenCode 2.3.2 path. When `HERDR_CHILD_PANES_AUTH_PROFILE` is unset, the Native TUI entry selects only a unique approved profile matching fresh trusted observations; automatic selection requires explicit opt-in through `HERDR_CHILD_PANES=true` or Boolean `options.childPanes.enabled: true`, and either explicit disable dominates. An unset profile alone is not a stop switch after opt-in. Invalid explicit profiles do not fall back to automatic selection. The 2.5.1 candidate branch also requires bounded `HERDR_CHILD_PANES_MAX=1` evaluation; consult the [configuration reference](configuration.md). Do not use released `2.2.0` for this candidate and do not deploy it to production. An already-loaded release must be replaced with an updated artifact to gain automatic profile selection.

### Scope and residual risk
- Linux, same host, same OS user, registered local OpenCode service only. Remote, standalone, unauthenticated servers and other platforms are unsupported.
- Candidate A adoption is approved and its Child flow verification is recorded (2026-12-06). Residual-risk notes below that predate the disposition remain part of the acceptance record. The 2026-12-06 RV-05 observation directly found the authorized injected value still present in the Child's Linux `/proc/<pid>/environ` after scrubbing; this is the kernel-visible exec-time environment, not evidence that a later subprocess inherited the value. The earlier same-day interpretation that Bun-runtime scrubbing left no such residue may reflect a measurement error and is superseded by the RV-05 observation. Deleting from `process.env` suppresses inheritance into future child processes but does not rewrite `/proc/<pid>/environ` or erase process memory. The credential risk acceptances R-01–R-04 remain in force. Formal host acceptance is still blocked, so no profile authorizes production credential use.
- Child executable selection (2026-12-06): the credential-carrying launcher no longer spawns a bare PATH command. It selects the kernel-attested executable image (`/proc/<pid>/exe`) of the authenticated service process, re-checks it with a credential-free version probe against the verified service version, spawns exactly that absolute path, and re-binds the spawned image after spawn (mismatch is killed; a failed verification denies the launch with no credential prepared). A wrapper or interpreter image fails the probe and is rejected. The verification-to-spawn window (file substitution TOCTOU) and the `--server` capability of non-service binaries are documented residual risks, not OS-level integrity guarantees.
- Separately accepted under B01: Herdr operation checks are non-atomic (TOCTOU); this does not authorize credential inheritance or profile activation.
- Not accepted by the Owner: nothing outstanding under the current disposition. The non-atomic window between the Root's evidence reply and the launcher start (R-03) is conditionally accepted, bounded by the launch TTL, one-use consumption and revalidation; earlier deferred judgments remain as history in the evidence log.
- Not verified: formal packaged-product host acceptance, the full AC-01–AC-13 matrix, production use of any authentication profile, Child B attach and Root/other-Pane preservation in the Issue #68 candidate trial, and whether `server.info().urls[0]` is the trailing-slash canonical URL the handoff requires. Formal policy adoption does not change the historical PARTIAL runtime result; the MAX=1 evidence remains scoped to its original build, and MAX=2 / multiple Child behavior remain unverified.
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
