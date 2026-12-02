# Sonar Duplication Reduction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the duplicate passive-target fixture so PR #55 meets SonarCloud's new-code duplication threshold without changing test coverage or runtime behavior.

**Architecture:** Move the shared `target` fixture structure into a parameterized builder in a test-support module. Preserve each suite's clock and directory values; keep each suite's assertions intact.

**Tech Stack:** TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-sonar-duplication-design.md`

## Global Constraints

- Do not change production code or SonarCloud quality-gate configuration.
- Preserve the existing test cases and their assertions.

## Review Focus

- Each suite preserves its existing clock and directory values; verify both suites pass unchanged.
- The fixture helper is only used by tests and introduces no runtime behavior.

---

### Task 1: Extract the shared passive-target fixture

**Files:**
- Create: `test-support/passive-target-fixture.ts`
- Modify: `test/passive-channel.test.ts`
- Modify: `test/passive-target.test.ts`

**Interfaces:**
- Produces: `createPassiveTargetFixture(now: number, directory: string)`, returning the shared target shape with the supplied clock and directory.

- [x] **Step 1: Run the affected tests before refactoring**

Run: `npx vitest run test/passive-channel.test.ts test/passive-target.test.ts`
Expected: PASS.

- [x] **Step 2: Extract the shared fixture structure**

Move the shared target structure into `test-support/passive-target-fixture.ts` as `createPassiveTargetFixture(now, directory)`. Call it from both suites with their existing clock and directory values. Do not alter test assertions.

- [x] **Step 3: Run the affected tests after refactoring**

Run: `npx vitest run test/passive-channel.test.ts test/passive-target.test.ts`
Expected: PASS.

- [x] **Step 4: Check the diff**

Run: `git diff --check`
Expected: no whitespace errors; both test files consume the common fixture.

- [ ] **Step 5: Confirm SonarCloud's PR duplication condition**

Expected: the new-code duplication density is below 3%.
