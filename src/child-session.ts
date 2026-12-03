export type ChildSessionState =
  | "waiting_activity"
  | "spawning"
  | "attached"
  | "idle_pending"
  | "closing"
  | "reopenable"
  | "closed"
  | "ignored"
  | "failed";

export type ChildSessionCloseReason = "idle" | "deleted";

export interface ChildSession {
  readonly sessionId: string;
  readonly parentId: string;
  readonly state: ChildSessionState;
  readonly paneId?: string;
  readonly closeReason?: ChildSessionCloseReason;
  readonly reopenRequested: boolean;
  readonly failureReason?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** A parent is terminal only once its lifecycle ended or deletion made close permanent. */
export function isTerminalChildParent(parent: ChildSession | undefined): boolean {
  if (!parent) return false;
  if (parent.state === "closing") return parent.closeReason === "deleted";
  return parent.state === "closed" || parent.state === "ignored" || parent.state === "failed";
}

export interface ChildSessionRegistry {
  register(sessionId: string, parentId: string): boolean;
  get(sessionId: string): ChildSession | undefined;
  has(sessionId: string): boolean;
  isTrackedDescendant(sessionId: string): boolean;
  transitionTo(sessionId: string, state: ChildSessionState): boolean;
  setPaneId(sessionId: string, paneId: string): void;
  clearPaneId(sessionId: string): void;
  setCloseReason(sessionId: string, reason: ChildSessionCloseReason): void;
  setReopenRequested(sessionId: string, requested: boolean): void;
  clearCloseMetadata(sessionId: string): void;
  setFailureReason(sessionId: string, reason: string): void;
  listActive(): readonly ChildSession[];
  listByState(state: ChildSessionState): readonly ChildSession[];
  /** Reserve one slot in the owner-generation's child-pane capacity ledger. */
  reservePaneCapacity(sessionId: string, maxPanes: number): boolean;
  /** True only while at least one spawn owns a reservation awaiting a split. */
  hasPaneCapacityReservation(): boolean;
  /** Replace a spawn reservation with the pane created by that spawn. */
  trackPaneCapacity(sessionId: string, paneId: string): void;
  /** Release a spawn reservation when no pane was created. */
  releasePaneCapacityReservation(sessionId: string): void;
  /** Release a tracked pane only after Herdr confirms it is closed. */
  releasePaneCapacity(paneId: string): void;
  /** Retain capacity for a split whose outcome is unknown and has no pane ID. */
  retainUnknownPaneCapacity(): void;
  /** Number of reservations, tracked panes and unresolved split outcomes. */
  paneCapacityCount(): number;
  /** Store the pending timer handle for a session, replacing any previous one. */
  setTimer(sessionId: string, timer: SessionTimer): void;
  /** Return the pending timer handle for a session, if any. */
  getTimer(sessionId: string): SessionTimer | undefined;
  /** Cancel and forget the pending timer handle for a session; no-op if absent. */
  clearTimer(sessionId: string): void;
  /** Cancel and forget every pending timer handle. */
  clearAllTimers(): void;
}

export const CHILD_SESSION_TRANSITIONS: Readonly<
  Record<ChildSessionState, readonly ChildSessionState[]>
> = {
  waiting_activity: ["spawning", "closing", "ignored", "failed"],
  spawning: ["attached", "closing", "failed"],
  attached: ["idle_pending", "closing", "failed"],
  idle_pending: ["attached", "closing", "failed"],
  closing: ["reopenable", "closed", "failed"],
  reopenable: ["spawning", "closing"],
  closed: [],
  ignored: [],
  failed: [],
};

export interface CreateChildSessionRegistryOptions {
  readonly now?: () => number;
  /** Timer cancellation used by clearTimer/clearAllTimers. */
  readonly clearTimeout?: typeof globalThis.clearTimeout;
}

/**
 * Handle for a scheduled timer, as returned by `setTimeout`.
 */
export type SessionTimer = ReturnType<typeof setTimeout>;
