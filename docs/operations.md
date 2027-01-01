# Operations

This runbook covers day-to-day operation of `herdr-opencode-child-panes`. For exact behavior, see [SPEC.md](../SPEC.md). For setup, see [getting-started.md](getting-started.md).

## Monitoring / expected logs

The plugin logs lifecycle events and warnings:

- Child session registered (`waiting_activity`).
- Pane split and attach attempted.
- Attach success or failure.
- Idle timer started and cancelled.
- Pane close and final state (`reopenable`, `closed`, `failed`, `ignored`).
- `idle-closed child became reopenable` after the idle grace period closes the pane.
- `work requested reopen while idle close was in progress` when work arrives during an idle close.
- `later idle cancelled pending reopen` when a later idle signal overrides the reopen demand.
- `Child reopened and attached` when an idle-closed session resumes work.
- `Reopen deferred because capacity was full` when a reopen attempt cannot reserve a pane slot.
- `pending reopen cancelled because session.deleted arrived` when deletion overrides a pending reopen.
- `Pre-registration deletion prevented child registration` when a session is deleted before ownership resolution finishes.
- `reopen enqueue failed because the serialized queue was unavailable` when disposal prevents a handoff.

## Runtime diagnostic file

With `HERDR_CHILD_PANES_DEBUG=true` (or exact `1` / `yes`, case-insensitive), the plugin writes allowlisted runtime events and outcomes under:

```text
$HOME/.local/state/opencode-herdr-child-panes/diagnostics/instances/<runtime-instance-id>/runtime-diagnostics.jsonl
```

Each Runtime instance has its own UUID directory. Root and Child records share the diagnostic-only runtime instance ID and opaque numeric Root/Child correlations; the passive Child launcher inherits those values. Records also contain the Runtime instance ID, process ID, process start time, build identity, timestamp, and allowlisted outcome. The correlations are observational only and confer no ownership or execution authority.

The files contain only fixed categories and numeric temporary correlation values plus bounded timing/count/boolean fields. They exclude credentials, session and pane IDs, conversation/tool content, arbitrary event payloads, and exception messages. Diagnostic status warnings use fixed, non-secret messages on stderr; pane-management results are not changed by diagnostic failures.

Directories and files use `0700` and `0600` permissions. Writes fail closed on ownership, permission, file-type, or symlink mismatches. Per-instance storage is limited to 256 KiB and aggregate storage under `diagnostics` is limited to 8 MiB. Lower-priority summary records cannot consume the critical-record reserves (16 KiB per instance and 1 MiB aggregate). Noise events are summarized in batches of 128.

The asynchronous writer has a 64 KiB pending-byte limit, including active writes, and reserves up to 16 KiB for important records. Records that cannot be admitted are dropped, not represented as written, and do not block pane management. A warning is emitted at most once per instance for pending-queue pressure. After a writer observes its per-instance or aggregate storage quota as full, that Runtime instance stops further diagnostic I/O. Existing quotas are not increased to recover capacity.

Quota writes use the shared `.quota-lock` directory under `diagnostics`. Lock acquisition retries at most 20 times with 5 ms between attempts. If the lock remains unavailable, the writer stops diagnostics and emits one fixed warning; it does not delete or take over the lock. A lock can remain after an abrupt process exit. Diagnostic unavailability or dropped records do not mean that Runtime startup, authentication, ownership checks, or Pane operations failed; conversely, missing diagnostic records are not evidence that those operations succeeded.

The `$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl` path is the legacy single-log location. Existing legacy logs are preserved and not migrated or overwritten. They continue to count toward the aggregate quota because they remain under `diagnostics`.

### Preserve, inspect, and clean diagnostic evidence safely

Treat diagnostic logs as evidence. Before cleanup, stop the exact Runtime instance that writes the selected instance directory. Archive into a new, owner-only destination; do not overwrite an existing archive. For example, after setting `INSTANCE_ID` to the exact UUID and choosing a new `ARCHIVE_ROOT`:

```sh
umask 077
test ! -e "$ARCHIVE_ROOT"
mkdir -m 700 -- "$ARCHIVE_ROOT"
cp -R -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/instances/$INSTANCE_ID" "$ARCHIVE_ROOT/"
```

Only after confirming the archive is complete, remove the selected JSONL file—not its parent directory—to free quota:

```sh
rm -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/instances/$INSTANCE_ID/runtime-diagnostics.jsonl"
```

Do not bulk-delete `diagnostics`, `instances`, or any parent directory. Do not delete the separate ownership/recovery state at `$HOME/.local/state/opencode-herdr-child-panes/recovery`; diagnostics and ownership/recovery state are distinct.

### Recover a residual quota lock

Automatic stale-lock recovery is intentionally not provided. The lock contains no reliable process-liveness proof, so age or PID alone is not a safe reason to remove it. First stop the exact Runtime writer and independently confirm that no process can still write to this diagnostics root. If that cannot be established, leave the lock untouched and keep diagnostics stopped. Once no writer remains, inspect the exact lock and remove it only if it is a real directory owned by the current user with private permissions:

```sh
set -eu
DIAGNOSTICS_ROOT="$HOME/.local/state/opencode-herdr-child-panes/diagnostics"
LOCK="$DIAGNOSTICS_ROOT/.quota-lock"
test -d "$LOCK"
test ! -L "$LOCK"
test "$(stat -c '%u' -- "$LOCK")" = "$(id -u)"
test "$(stat -c '%a' -- "$LOCK")" = 700
rmdir -- "$LOCK"
```

Do not use recursive removal, do not remove the lock while any writer may be alive, and do not remove any ownership/recovery marker. If inspection or `rmdir` fails, preserve the path and investigate rather than forcing recovery.

The allowlisted lifecycle events make Root and Child activity distinguishable:

- `root.pulse` records Root Evidence Pulse publication or failure. Each record has a timestamp, the pulse TTL (`ttlMs: 5000`), and, after the first pulse, `elapsedMs` since the previous successful pulse.
- `child.heartbeat` records a Child Status update as `active`, `route-only`, `cleared`, or `failed`. Successful status writes include their timestamp, TTL (`ttlMs: 5000`), and interval (`elapsedMs`) from the previous successful write.
- `child.evidence` records Root acceptance (`accepted`), freshness rejection (`stale`), or another validation rejection (`rejected`) for the correlated Child.
- `child.lifecycle` records idle timer start/cancellation, idle-close request/result, the resulting `reopenable` or `closed` state, and confirmed capacity release or retained capacity after close failure. `count` is the configured grace period for timer start and the number of managed capacity slots still used for capacity events.

These records use only opaque numeric Child correlations; they do not include session IDs, pane IDs, or status payloads. Root pulses are not Child heartbeats. Automatic Idle Close for an approved product profile is controlled by the product TUI entry and its normal policy; `HERDR_CHILD_PANES_LAB_IDLE_CLOSE` is Lab-entry-only and does not control the product entry.

## Idle timeout behavior

A child pane is closed after it has been idle for `HERDR_CHILD_PANES_IDLE_MS` milliseconds (default `10000`).

- Idle is triggered by V2.3.2 execution succeeded/failed/interrupted (user, superseded, inactivity), or legacy idle status/event. Shutdown interruption is ignored as a close signal. Guarded close still requires a valid owned target.
- If an idle signal arrives while a session is still `spawning`, deferred idle cleanup is scheduled; the grace timer starts after attach unless a supported V2 activity signal cancels it.
- Supported Native V2 activity (`session.execution.started`, `session.step.started`, `session.text.started`, `session.reasoning.started`, or `session.tool.called`) is normalized to internal `session.status: busy`. During `idle_pending` it cancels the close timer and keeps the existing pane attached. Raw busy status and legacy `message.*` events are not Native work signals.
- When the grace period expires, a successful guarded close makes the session `reopenable`. The OpenCode child session is not deleted or interrupted. After confirmed attach or close, bounded rebalancing is attempted only for a proven managed right-column layout (B05); unknown or foreign panes and unproven geometry skip resize.
- The timer lives in memory. If OpenCode restarts, pending timers are lost. Already-attached panes remain open until the session is deleted or becomes idle again.

## OpenCode 2.5.1 policy and bounded acceptance

The fixed `candidate-a-local-service-2.5.1` profile is `VERIFIED` / `APPROVED`
for OpenCode `2.5.1`, Herdr `0.9.4` and `0.9.5`, and Protocol `22`, with
`defaultEnabled: false`. Explicit feature opt-in and
fresh authentication to the registered local service remain required. Existing
ownership, authority, target-identity, replay, executable attestation, guarded
rollback, and close checks are unchanged.

The ordinary product `./tui` entry performs automatic Idle Close for this
approved profile after `HERDR_CHILD_PANES_IDLE_MS`. The separate `src/lab-tui.ts`
entry remains a non-packaged Lab entry built into `dist-lab/`; it is not the
product entry and cannot be selected through the package's `./tui` export.
`HERDR_CHILD_PANES_LAB_IDLE_CLOSE` and `HERDR_RUNTIME_LAB_ID` remain scoped to
that Lab entry and are not a product activation mechanism.
The Lab entry enables automatic Idle Close only when the exact Lab opt-in is
`1` and the Lab ID is valid. Runtime Lab images carry their build-time entry
mode; `start` inspects that label and refuses missing, unknown, uninspectable,
or mismatched identities before running a container. This label identifies only
the entry mode, not the artifact SHA-256 or Runtime Build Identity.

The single isolated MAX=1 evaluation for this candidate is **PARTIAL** and its
observations are scoped to the identified evaluation artifact below. The smoke
CLI's nonzero `agent_prompt_stalled` result is a stall heuristic; independently
preserved Child A completion and lifecycle evidence exist despite that result.
It does not establish MAX=2, multiple Child behavior, or packaged-product host
acceptance:

| Acceptance item | Result |
| --- | --- |
| Product `./tui` artifact / loaded identity | The Lab build context used the ordinary `./tui` entry; runtime diagnostics recorded `sha256:707c571b84cddd82cc9ec1a30775252f38e419f1c910804bbe5d054b85f5d863`. The worktree's `dist/tui.js` SHA-256 was `d57891afe172eb1dc223e11709e347023d0b36db3d737884ffb939805588c569`. |
| Activation, registered-service authentication, and ownership | PASS in the isolated trial; diagnostics recorded the approved activation, matching versions, credential-present category, authenticated result, and valid ownership. No credential value was read. |
| Child A attach, heartbeat, completion, normal Idle Close, and capacity release | PASS in the preserved instance diagnostics: attach/completion evidence, 10 active heartbeat records, correlated `idle-close-confirmed`, `capacity-released`, and `idle-reopenable`. |
| `agent_prompt_stalled` boundary | The smoke CLI returned nonzero `agent_prompt_stalled` while waiting for the Root `herdr agent prompt ... --wait` operation; no retry was made. This heuristic did not negate separately preserved Child A completion and lifecycle evidence. |
| Child B request / registration / attach | UNKNOWN / not passed. Later attempts were recorded as `idle-before-registration`; there is no Child B registration or attach-success record. |
| Root and unrelated-Pane preservation | UNKNOWN. The initial Root preflight reported a pane present, but no complete before/after Root/Pane snapshot was preserved. |
| MAX=2, multiple Child behavior, and packaged-product host acceptance | NOT_RUN / unverified. |

The runtime identity is computed from the loaded JavaScript artifact tree; it
ties the observations to this evaluation artifact, not to any `master` or
published build. The diagnostic archive is preserved locally and contains no
Root/Pane snapshot. Missing events are not proof of success. No additional
Runtime trial is authorized by this record.

Same-OS-user visibility of the Child's exec-time environment through Linux
`/proc/<pid>/environ` remains a credential risk. Candidate approval does not
accept or reduce this risk.

To disable the feature, set `HERDR_CHILD_PANES=false` or Boolean
`options.childPanes.enabled: false`, unset `HERDR_CHILD_PANES_AUTH_PROFILE`,
and restart the Root TUI. Either explicit disable wins over an enable in the
other source. Leaving the profile unset alone does not stop an opted-in Root.
Rollback does not close existing Child panes; do not close an unverified pane
or clear an unresolved Recovery Marker. Automatic Idle Close remains subject to
the full guard and only releases capacity after confirmed close.

Avoid manually closing an attached Child pane while its Root manager is active. External closes are not immediately reconciled; the registry may retain the `attached` state and capacity reservation. This does not authorize the plugin to close a replacement or unrelated pane. If state becomes uncertain, disable the feature and restart only after checking the surviving panes and Root recovery state.

The TUI emits fixed, non-secret activation toasts for profile, environment, version/authentication, ownership, and management start. It does not show credential values, authorization headers, conversation/storage contents, or raw session IDs. Absence of a toast cannot distinguish an unloaded plugin from a host that suppresses toast display.

## Reopen after idle close

- Idle cleanup closes only the managed pane; the same OpenCode child session can later resume work.
- Later supported V2 activity on the same session can create a new guarded pane; the passive Child TUI navigates to the existing session through the public router, subject to capacity and ownership checks.
- If the work signal arrives while the idle close is still running, the close is allowed to finish first and then the session reopens through the same serialized mutation queue.
- A later idle signal during the close cancels any pending reopen demand for that close.
- Once `session.deleted` arrives, the session can never reopen.

## Capacity limits

The maximum number of concurrently managed child panes is controlled by `HERDR_CHILD_PANES_MAX` (default `4`).

- Initial creation requests beyond the limit are recorded as `ignored` with reason `capacity_limit`.
- Reopen attempts that find capacity full remain in `reopenable`. They do not set `failureReason` and do not transition to `ignored`. A later work signal retries when capacity is available.
- Capacity is counted from active registry sessions whose `session.paneId` is defined. `reopenable` sessions have no pane ID and do not count toward capacity.
- Because mutations are serialized, concurrent events cannot exceed the limit.

## Retry and failure behavior

- **Split failure**: session moves to `failed`; child session continues running.
- **Attach failure**: the just-split pane is closed immediately to avoid orphans; session moves to `failed`.
- **Close failure**: retried with bounded backoff. After retries are exhausted, the session moves to `failed` with reason `close_failed`. No reopen is attempted after a close failure.
- **Reopen capacity pressure**: session remains `reopenable`; retry on the next work signal when capacity is available.
- **Queue unavailable during handoff**: `reopenable -> spawning` succeeds, but the serialized queue has been disposed; the session moves to `failed` with reason `spawn_failed`.
- A Herdr CLI error never crashes OpenCode. The plugin logs a warning and stops processing the affected child.

## Security notes

- Commands passed to `herdr pane run` are shell-quoted so event-derived session IDs cannot inject shell syntax.
- Attach logs show server URLs truncated to the origin only. Credentials, query strings, and fragments are not logged.
- `OPENCODE_SERVER_PASSWORD` and `OPENCODE_SERVER_USERNAME` are inherited only into the `opencode attach` child process; they are not read or stored by the plugin.
- The plugin reads the full layout of the Root's tab for B05 and checks Root and owned Child identities. Reading is not mutation authority: Herdr mutations require the existing guard, unproven or foreign panes deny resize, and the Root is never closed. Identity is revalidated before and after operations (confirmed absence after successful close); the non-atomic TOCTOU limitation remains.

## Current limitations

- Only `right` and `down` split directions are used, matching Herdr's supported directions.
- Idle timers are in-memory and are lost on OpenCode restart.
- `message.part.delta` events are handled defensively but are not part of the current SDK event union.
- Integration tests that exercise a real Herdr binary are gated by `HERDR_BINARY` and are skipped when that variable is unset.
- Nested child sessions are tracked, but visualization depth is subject to the same capacity limit and depth-first ordering is not guaranteed.

## Troubleshooting checklist

| Symptom | Check |
| --- | --- |
| No panes appear | `HERDR_ENV` and `HERDR_PANE_ID` are present; the Native `./tui` plugin is loaded; automatic profile selection has explicit opt-in through strict `HERDR_CHILD_PANES=true`-like input or Boolean `options.childPanes.enabled: true`; neither setting explicitly disables activation; trusted observations uniquely match an approved profile. |
| 2.5.1 remains inactive | Explicitly opt in with `HERDR_CHILD_PANES` set to `1`, `true`, or `yes` (without surrounding whitespace), or Boolean `options.childPanes.enabled: true`; confirm neither source explicitly disables activation. The profile variable may be omitted when fresh observations uniquely match the approved 2.5.1 policy. Inspect the startup toast and confirm the updated plugin artifact is loaded. |
| Pane opens but stays blank | `opencode` is on the `PATH` in the new pane; the OpenCode server is reachable. |
| Too many panes | `HERDR_CHILD_PANES_MAX` value and active registered sessions with pane IDs. |
| Idle panes stay open | `HERDR_CHILD_PANES_IDLE_MS`; whether active status keeps resetting the timer. |
| 2.5.1 idle pane stays open | In the candidate branch, confirm explicit opt-in through strict `HERDR_CHILD_PANES=true`-like input or Boolean `options.childPanes.enabled: true`, confirm neither source explicitly disables activation, and verify the matching authenticated service, unique approved profile selection, and product `./tui` entry. Idle Close uses `HERDR_CHILD_PANES_IDLE_MS`; the Lab-only environment variables do not enable product management. |
| A closed idle pane does not reopen | Supported V2 activity arrived; capacity was available; session was not deleted; ownership and attach evidence remained valid. |
| Attach logs show no server details | Expected: credentials and query strings are intentionally removed. |
| Panes closed externally confuse the plugin | Restart OpenCode to rebuild layout state for new children. |
