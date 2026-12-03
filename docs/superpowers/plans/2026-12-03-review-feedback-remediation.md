# Review Feedback Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve the verified review findings without changing the rejected shutdown finding or enabling an unapproved profile.

**Architecture:** Keep all Herdr mutations behind the existing guarded client. Use Root-issued launch records and pane identity for post-deletion close authorization, retain a separate split-derived capability for rollback before launch confirmation, make launch admission/retirement outcomes explicit, drain admitted orchestration work before Root shutdown, and prevent timeout/poll scheduling from waiting on inherited pipes or accumulating ticks. Update only the affected compatibility tests and user-facing status documentation.

**Tech Stack:** TypeScript ESM, Vitest, Node.js child processes, Markdown.

**Spec:** Original review findings in the 2026-12-03 user request, as technically evaluated in the preceding turn, plus the approved drain design in `docs/superpowers/specs/2026-12-03-orchestrator-dispose-drain-design.md` and the approved rollback design in `docs/superpowers/specs/2026-12-03-unconfirmed-pane-rollback-design.md`.

## Global Constraints

- Do not enable an authentication profile, change product scope, or activate production behavior.
- Preserve Guard authorization, owner-generation fencing, result classification, and Recovery Marker retention.
- Leave `guarded.shutdown()` unchanged: its current serialized shutdown waits for admitted requests.
- Orchestrator disposal must close queue admission and await previously admitted queue work before Native Root cleanup returns.
- Use the current feature branch; do not reset or overwrite unrelated work.
- Run focused regression tests and the full suite before claiming completion.

## Review Focus

- Deleted child sessions: close only a pane whose Root-issued creator record and current Herdr pane identity still match.
- In-flight launch retirement: do not register a retired target or leave its startup authority usable.
- Failed first launch pulse: return no launch and remove all local launch tracking.
- Timeout descendants: return at timeout even when descendants hold inherited output pipes.
- Slow TUI polling: skip overlapping ticks while cleanup still awaits active work.
- Orchestrator disposal during an in-flight attach: wait for its rollback to finish before Root shutdown.
- Unconfirmed pane rollback: authorize cleanup only from this Root's exact verified split result, while ordinary close remains dependent on confirmed launch evidence.

---

### Task 1: Guarded native lifecycle

**Files:**
- Modify: `src/native-management.ts`
- Modify: `src/pane-orchestrator.ts`
- Test: `test/native-management.test.ts`
- Test: `test/pane-orchestrator.test.ts`

- [x] Add regressions for closing a deleted child from retained Root creator/pane evidence, final attach validation after `childEvidence()`, and terminal parent-state changes during ownership resolution.
- [x] Run `npx vitest run test/native-management.test.ts test/pane-orchestrator.test.ts`; confirm the new regressions fail for the intended missing checks.
- [x] Implement close authorization using retained Root launch provenance plus current pane identity through the existing Guard; recheck attach deadline/stopped state; synchronously recheck parent state before registration and clear the pending request when terminal.
- [x] Re-run the focused tests and commit this task.

### Task 2: Root launch issuance and retirement

**Files:**
- Modify: `src/root-runtime.ts`
- Modify: `src/root-launch.ts` if registry semantics need adjustment
- Test: `test/native-management.test.ts`

- [x] Add regressions for retirement while `issueLaunch()` is in flight and for failure of the initial evidence pulse.
- [x] Run `npx vitest run test/native-management.test.ts`; confirm the new regressions fail for the intended launch races.
- [x] Record per-pane retirement through issuance; revoke retired targets and prevent startup authority; make `track()` report initial pulse success and undo launch/local tracking on failure.
- [x] Re-run the focused tests and commit this task.

### Task 3: Process timeout and TUI poll scheduling

**Files:**
- Modify: `src/run-command.ts`
- Modify: `src/tui-plugin.ts`
- Test: `test/run-command.test.ts`
- Test: `test/tui-plugin.test.ts`

- [x] Add a child-process regression where a descendant keeps stdout/stderr open after the direct process is killed, plus a slow-poll regression proving ticks are not queued.
- [x] Run `npx vitest run test/run-command.test.ts test/tui-plugin.test.ts`; confirm the new regressions fail for the intended timeout/scheduling issues.
- [x] Kill the process group where supported, close inherited output pipes on timeout, and gate polling so an active step is not enqueued repeatedly; preserve cleanup waiting for active work.
- [x] Re-run focused tests. Commit this task after recording the completed verification.

### Task 4: Public compatibility and test coverage

**Files:**
- Modify: `src/v2-plugin.ts`
- Modify: `test/legacy-retirement.test.ts`
- Modify: `test/native-management.test.ts`
- Modify: `test/passive-launcher-core.test.ts`
- Modify: `test/tui-contract.test.ts`
- Modify: `test/tui-plugin.test.ts`
- Modify: `test/v2-plugin.test.ts`

- [x] Add a compile-time/runtime compatibility assertion for the optional deprecated `{ herdrClient }` argument to `setupV2`, and strengthen the requested test assertions/cleanup/environment isolation.
- [x] Run `npm run typecheck` and focused tests for the changed test files; confirm the compatibility assertion fails before the signature update.
- [x] Accept and ignore the optional legacy argument; keep the retired no-op behavior. Keep all test cleanup and assertions deterministic.
- [x] Re-run typecheck and focused tests and commit this task.

### Task 5: Documentation and current-state comments

**Files:**
- Modify: `docs/superpowers/specs/2026-11-25-opencode-v2.3.2-compatibility-design.md`
- Modify: `docs/migration-v2.md`
- Modify: `docs/superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md`
- Modify: `docs/superpowers/plans/2026-11-25-opencode-v2.3.2-compatibility-plan.md`
- Modify: `README.md`
- Modify: `README.ja.md`
- Modify: `src/tui.ts`

- [x] Update credential acceptance, current catalog adoption, legacy usage guidance, and TUI entry comments without claiming profile activation or host acceptance.
- [x] Run `git diff --check` and inspect the documentation diff against `src/auth-catalog.ts`.
- [x] Commit this task.

### Task 6: Drain pane orchestration before Root shutdown

**Files:**
- Modify: `src/async-queue.ts`
- Modify: `src/pane-orchestrator.ts`
- Test: `test/async-queue.test.ts`
- Test: `test/pane-orchestrator.test.ts`
- Design: `docs/superpowers/specs/2026-12-03-orchestrator-dispose-drain-design.md`

**Interfaces:**
- Consumes: `AsyncQueue.enqueue<T>()` and `AsyncQueue.dispose()`; `PaneOrchestrator.dispose(): Promise<void>`.
- Produces: `AsyncQueue.drain(): Promise<void>`, which resolves when all work admitted before queue disposal has settled; orchestrator disposal awaits it.

- [x] **Step 1: Write failing queue and orchestrator regressions.** In `test/async-queue.test.ts`, add `drains tasks admitted before dispose`: hold the first queued task, enqueue a second task that also waits on a deferred promise, dispose, call `drain()`, and assert drain stays pending through both tasks and their FIFO completion. In `test/pane-orchestrator.test.ts`, add `waits for in-flight attach rollback before disposing`: hold attach, start dispose and assert it remains pending; resolve attach as failed, hold the rollback `closePane(NEW_PANE_ID)` call, assert dispose is still pending, then resolve the close and verify disposal completes.
- [x] **Step 2: Run the focused tests and verify the intended failures.**

```bash
npx vitest run test/async-queue.test.ts test/pane-orchestrator.test.ts -t 'drains tasks admitted before dispose|waits for in-flight attach rollback before disposing'
```

Expected: `drain()` is not available yet, and the orchestrator regression observes disposal resolve while attach is still blocked.

- [x] **Step 3: Implement queue draining.** Add `drain(): Promise<void>` to `AsyncQueue`, returning the failure-isolated queue tail. In `PaneOrchestrator.dispose()`, close queue admission with `queue.dispose()` and then await `queue.drain()` before returning.
- [x] **Step 4: Re-run the focused tests.** Run the command from Step 2; both regressions must pass.
- [x] **Step 5: Commit this task.**

```bash
git add src/async-queue.ts src/pane-orchestrator.ts test/async-queue.test.ts test/pane-orchestrator.test.ts docs/superpowers/specs/2026-12-03-orchestrator-dispose-drain-design.md docs/superpowers/plans/2026-12-03-review-feedback-remediation.md
git commit -m "fix: drain pane orchestration before root shutdown"
```

### Task 7: Roll back panes before launch confirmation

**Files:**
- Modify: `src/guarded-herdr-client.ts`
- Modify: `src/native-management.ts`
- Modify: `src/pane-orchestrator.ts`
- Test: `test/native-management.test.ts`
- Test: `test/pane-orchestrator.test.ts`
- Design: `docs/superpowers/specs/2026-12-03-unconfirmed-pane-rollback-design.md`

**Interfaces:**
- Consumes: `runtime.guarded.executeAttachSplit()`'s owner-verified `MutationResult<TypedMutationEvidence>` and the existing `RootRuntime.retire(paneId)` lifecycle.
- Produces: `Guarded.executeRollbackClose(input: { kind: "close"; paneId: string; generation: string }, split: MutationResult<TypedMutationEvidence>): Promise<MutationResult<TypedMutationEvidence>>`, which accepts only the exact verified split for that pane; `CreatePaneOrchestratorOptions.rollbackPane?: (paneId: string) => Promise<boolean>`, supplied by Native management for unconfirmed-spawn cleanup.

- [x] **Step 1: Write the failing regressions.** Update the guarded-adapter attach-failure test to assert ordinary `closePane()` remains denied, the launch/startup evidence is retired, and the retained exact split can be rolled back once. Add cases that refuse a different pane ID, a changed pane identity, and a stale grant after `adapters.forget()`. Verify successful attach clears its rollback grant. Add orchestrator coverage that uses rollback for attach failure and deletion before attach confirmation, but keeps ordinary close for deletion after successful attach.
- [x] **Step 2: Run the focused tests and verify the intended failures.**

```bash
npx vitest run test/native-management.test.ts test/pane-orchestrator.test.ts
```

Expected: the new regression cannot complete a verified rollback because the dedicated guarded operation and orchestrator callback are not wired; ordinary close remains denied for the unconfirmed split.

- [x] **Step 3: Add `executeRollbackClose()` to the target-guarded client.** Require a same-owner verified split result whose pane ID matches the close request. Reuse the existing owner, live pane identity, Recovery Marker, mutation classification, and post-close absence checks; do not let ordinary `execute({ kind: "close" })` use split-only evidence.
- [x] **Step 4: Preserve the split proof in Native management.** Keep each applied split result until attach succeeds, rollback close is verified, or `adapters.forget()` runs. Expose a rollback callback that retires launch/startup authority before attempting the dedicated guarded close, and consumes the split proof only after verified close.
- [x] **Step 5: Route only unconfirmed cleanup through rollback.** Add the optional orchestrator callback for compatibility with non-Native clients. Use it after attach failure and deletion before attach confirmation; use ordinary `closePane()` after attach succeeds. Native management must always supply the guarded rollback callback.
- [x] **Step 6: Re-run focused tests.** Run the command from Step 2; all rollback, identity, lifecycle, and existing close tests must pass.
- [x] **Step 7: Commit this task.**

```bash
git add src/guarded-herdr-client.ts src/native-management.ts src/pane-orchestrator.ts test/native-management.test.ts test/pane-orchestrator.test.ts docs/superpowers/specs/2026-12-03-unconfirmed-pane-rollback-design.md docs/superpowers/plans/2026-12-03-review-feedback-remediation.md
git commit -m "fix: 未確認ペインのロールバックを許可"
```

### Final verification

- [ ] Run `npm run lint`, `npm run typecheck`, `npm run test`, and `npm run build`.
- [ ] Review the complete diff, verify the rejected shutdown finding and Recovery Marker policy remain unchanged, request a fresh whole-branch review, then push the resulting commits to the current branch.
