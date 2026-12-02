export function createPassiveTargetFixture(now: number, directory: string) {
  return {
    version: 1,
    launchId: "launch-id",
    launchGeneration: "launch-generation",
    ownerGeneration: "owner-generation",
    issuedAt: now,
    expiresAt: now + 10_000,
    server: { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" },
    root: { sessionId: "root", incarnation: 10 },
    child: {
      sessionId: "child",
      incarnation: 20,
      location: { directory, workspaceID: null },
    },
    pane: {
      paneId: "pane",
      terminalId: "terminal",
      herdrSession: "session",
      socketPath: "/run/herdr.sock",
      workspaceId: "herdr-workspace",
      tabId: "tab",
    },
  };
}
