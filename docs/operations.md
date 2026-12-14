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

With `HERDR_CHILD_PANES_DEBUG=true` (or exact `1` / `yes`, case-insensitive), the plugin writes allowlisted runtime events and outcomes to `$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl`. The file contains only fixed categories and numeric temporary correlation values plus bounded timing/count/boolean fields. It excludes credentials, session and pane IDs, conversation/tool content, arbitrary event payloads, and exception messages; it is not written to TUI stdout/stderr.

The directory and file use `0700` and `0600` permissions. Writes fail closed on ownership, permission, file-type, or symlink mismatches, and stop when the file reaches 1 MiB. This data is local and readable by the same OS user. Remove only the log with:

```sh
rm -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl"
```

Do not delete the parent ownership/recovery state directory to clear diagnostics. Diagnostic write failures are intentionally ignored and do not block pane management.

The allowlisted lifecycle events make Root and Child activity distinguishable:

- `root.pulse` records Root Evidence Pulse publication or failure. Each record has a timestamp, the pulse TTL (`ttlMs: 5000`), and, after the first pulse, `elapsedMs` since the previous successful pulse.
- `child.heartbeat` records a Child Status update as `active`, `route-only`, `cleared`, or `failed`. Successful status writes include their timestamp, TTL (`ttlMs: 5000`), and interval (`elapsedMs`) from the previous successful write.
- `child.evidence` records Root acceptance (`accepted`), freshness rejection (`stale`), or another validation rejection (`rejected`) for the correlated Child.
- `child.lifecycle` records idle timer start/cancellation, idle-close request/result, the resulting `reopenable` or `closed` state, and confirmed capacity release or retained capacity after close failure. `count` is the configured grace period for timer start and the number of managed capacity slots still used for capacity events.

These records use only opaque numeric Child correlations; they do not include session IDs, pane IDs, or status payloads. Root pulses are not Child heartbeats. These diagnostics do not enable automatic idle close in the OpenCode 2.5.1 limited-use profile.

## Idle timeout behavior

A child pane is closed after it has been idle for `HERDR_CHILD_PANES_IDLE_MS` milliseconds (default `10000`).

- Idle is triggered by V2.3.2 execution succeeded/failed/interrupted (user, superseded, inactivity), or legacy idle status/event. Shutdown interruption is ignored as a close signal. Guarded close still requires a valid owned target.
- If an idle signal arrives while a session is still `spawning`, deferred idle cleanup is scheduled; the grace timer starts after attach unless a supported V2 activity signal cancels it.
- Supported Native V2 activity (`session.execution.started`, `session.step.started`, `session.text.started`, `session.reasoning.started`, or `session.tool.called`) is normalized to internal `session.status: busy`. During `idle_pending` it cancels the close timer and keeps the existing pane attached. Raw busy status and legacy `message.*` events are not Native work signals.
- When the grace period expires, a successful guarded close makes the session `reopenable`. The OpenCode child session is not deleted or interrupted. After confirmed attach or close, bounded rebalancing is attempted only for a proven managed right-column layout (B05); unknown or foreign panes and unproven geometry skip resize.
- The timer lives in memory. If OpenCode restarts, pending timers are lost. Already-attached panes remain open until the session is deleted or becomes idle again.

## OpenCode 2.5.1 limited use

The fixed 2.5.1 limited-use profile keeps Child creation, attach, status, guarded rollback, and confirmed-deletion cleanup. It does not arm automatic idle-close timers because independent Heartbeat continuity and normal idle-close reason/registry transition remain unknown. `HERDR_CHILD_PANES_IDLE_MS` therefore has no effect in this mode.

Avoid manually closing an attached Child pane while its Root manager is active. External closes are not immediately reconciled; the registry may retain the `attached` state and capacity reservation. This does not authorize the plugin to close a replacement or unrelated pane. If state becomes uncertain, disable limited use and restart only after checking the surviving panes and Root recovery state.

The TUI emits fixed, non-secret activation toasts for profile, environment, version/authentication, ownership, and limited-management states. It does not show credential values, authorization headers, conversation/storage contents, or raw session IDs. Absence of a toast cannot distinguish an unloaded plugin from a host that suppresses toast display.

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
| No panes appear | `HERDR_ENV` and `HERDR_PANE_ID` are present; `HERDR_CHILD_PANES` is not disabled. |
| 2.5.1 remains inactive | Use the exact `candidate-a-local-service-2.5.1` Profile and set both `HERDR_CHILD_PANES=true` and `HERDR_CHILD_PANES_LIMITED_USE=1`; inspect the startup toast. |
| Pane opens but stays blank | `opencode` is on the `PATH` in the new pane; the OpenCode server is reachable. |
| Too many panes | `HERDR_CHILD_PANES_MAX` value and active registered sessions with pane IDs. |
| Idle panes stay open | `HERDR_CHILD_PANES_IDLE_MS`; whether active status keeps resetting the timer. |
| 2.5.1 idle pane stays open | Expected in limited use: automatic idle close is disabled. |
| A closed idle pane does not reopen | Supported V2 activity arrived; capacity was available; session was not deleted; ownership and attach evidence remained valid. |
| Attach logs show no server details | Expected: credentials and query strings are intentionally removed. |
| Panes closed externally confuse the plugin | Restart OpenCode to rebuild layout state for new children. |
