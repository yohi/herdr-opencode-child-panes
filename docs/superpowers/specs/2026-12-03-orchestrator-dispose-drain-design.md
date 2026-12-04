# Orchestrator Dispose Drain Design

## Intent

Ensure Native Root cleanup does not return while an already-admitted pane
orchestration operation can still use Root-guarded Herdr capabilities. The
current cleanup awaits `orchestrator.dispose()` before forgetting adapters and
before Root shutdown, so disposal must settle the orchestrator's serialized
work before returning.

## Goals

- Stop accepting new queue work and await work already admitted to the queue.
- Preserve FIFO execution and the queue's existing failure-isolation behavior.
- Let an in-flight attach failure perform its pane rollback while the Root
  Guard is still available.
- Keep existing teardown behavior for established panes.

## Non-goals and constraints

- Do not change `guarded.shutdown()`, Guard authorization, Recovery Marker
  handling, authentication policy, or profile activation.
- Do not cancel in-flight operations or close established panes during
  disposal.
- Do not address the separate output-limit review note in this change.
- Disposal may take as long as already-admitted work takes to settle; returning
  earlier would reintroduce the shutdown race.

## Approaches

1. **Drain admitted queue work (selected):** add an awaitable drain operation
   to `AsyncQueue`; `PaneOrchestrator.dispose()` closes admission, then awaits
   the queue tail. This preserves the queue's current completion semantics and
   ensures attach/rollback settles before Native Root cleanup continues.
2. **Fence/cancel active spawns:** stop a split/attach chain and close its new
   pane during disposal. This changes teardown behavior and still must await
   non-cancellable Herdr and attach calls before Root shutdown.
3. **Defer the finding:** leave cleanup unchanged. This does not satisfy the
   independent review's readiness requirement, so the branch would remain
   unpushed.

## Verification

Add a deterministic regression that holds attach in flight, calls
`orchestrator.dispose()`, and confirms disposal remains pending. Resolve attach
as failed and verify the fresh pane rollback completes before disposal resolves.
