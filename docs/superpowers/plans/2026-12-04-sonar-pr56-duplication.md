# Sonar PR #56 Duplication Reduction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce PR #56's SonarCloud new-code duplication to at most 3% without losing test coverage or changing product behavior.

**Architecture:** Extract repeated test setup and fixture construction into small test-support or file-local helpers. Keep the distinct test cases and assertions in their current suites.

**Tech Stack:** TypeScript, Vitest, SonarCloud.

**Spec:** `docs/superpowers/specs/2026-12-04-sonar-pr56-duplication-design.md`

## Global Constraints

- Refactor test code only, guided by Sonar's duplication blocks.
- Preserve test cases, assertions, and fixture semantics.
- Do not change production behavior or Sonar configuration.
- Leave unrelated working-tree files untouched.

## Review Focus

- `test/native-management.test.ts`: deleted-pane route revalidation tests retain their distinct route-change timing and capacity assertions.
- `test/native-management.test.ts`: shutdown and deadline rejection tests retain their different stop/deadline conditions and both still reject attach.
- `test/native-management.test.ts`: rollback tests still reject changed pane identity and forgotten rollback proof.
- `test/tui-plugin.test.ts`: retiring a pane and stopping the Root runtime continue to revoke startup authority independently.
- `test/root-evidence.test.ts`: the shared auth and home-directory mocks continue to isolate each test's temporary directory.

---

### Task 1: Extract repeated Vitest mock setup

**Files:**
- Create: `test-support/vitest-mocks.ts`
- Create: `test/vitest-mocks.test.ts`
- Modify: `test/native-management.test.ts`
- Modify: `test/tui-plugin.test.ts`
- Modify: `test/root-evidence.test.ts`

**Interfaces:**
- Produces: `createFixtureAuthCatalogMock(original)` and `createHomeDirectoryOsMock(original, fixture)` shared async mock factories.
- Consumes: the existing `fixturePolicy` from `test-support/auth-fixture.ts` and each suite's existing `vi.hoisted` home fixture.

- [x] Add `test/vitest-mocks.test.ts` for both mock factories and run it to confirm it fails because the factories are not implemented yet.
- [x] Run `npx vitest run test/native-management.test.ts test/tui-plugin.test.ts test/root-evidence.test.ts` as the before-refactor characterization baseline.
- [x] Move the repeated mock-factory bodies into `test-support/vitest-mocks.ts`; leave `vi.mock` declarations in each suite and preserve their current fixture and cleanup behavior.
- [x] Run `npx vitest run test/vitest-mocks.test.ts test/native-management.test.ts test/tui-plugin.test.ts test/root-evidence.test.ts` and confirm all tests pass with their existing assertions unchanged.

### Task 2: Factor repeated native-management test preparation

**Files:**
- Modify: `test/native-management.test.ts`

**Interfaces:**
- Produces: file-local helpers for attaching a deleted-child pane, preparing an attach held on child evidence, and constructing the shared `ChildEvidence` fixture.
- Consumes: the existing `adapters()` test harness and the current test cases' options and timing controls.

- [x] Run `npx vitest run test/native-management.test.ts` before refactoring.
- [x] Replace only the duplicated setup in the stale-route/route-change tests, shutdown/deadline tests, and rollback tests with helpers; keep each scenario's distinct actions and assertions in its test.
- [x] Run `npx vitest run test/native-management.test.ts` and confirm all existing cases pass unchanged.

### Task 3: Factor remaining duplicated test setup and verify

**Files:**
- Modify: `test/tui-plugin.test.ts`
- Modify: `test/pane-orchestrator.test.ts`

**Interfaces:**
- Produces: a file-local startup-authority fixture helper for the two Root revocation tests and a file-local assertion helper for the duplicated parent-close ownership-resolution checks.
- Consumes: the current test harnesses and their existing assertions.

- [x] Run `npx vitest run test/tui-plugin.test.ts test/pane-orchestrator.test.ts` before refactoring.
- [x] Extract only the repeated setup/assertion blocks; preserve each test's distinct transition and trigger.
- [x] Run the same focused suites.
- [x] Run `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`, and `git diff --check`.
- [ ] Commit the spec, plan, and test-only refactor in one commit, then push the current PR branch.
- [ ] Confirm the new PR analysis reports new-code duplication at or below 3%; report the Sonar result separately if the check has not completed yet.
