import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OpenCode } from "@opencode/client/promise";
import { type Endpoint, Service } from "@opencode/client/service";
import { createTypedHerdrClient } from "./herdr-client.js";
import { buildPassiveChildLaunch } from "./passive-launcher-core.js";
import { consumeLauncherTarget } from "./passive-replay.js";
import { createRootEvidenceProvider } from "./root-evidence.js";

async function main(): Promise<number> {
  const encodedTarget = process.env.HERDR_CHILD_PANES_TARGET;
  const herdr = createTypedHerdrClient();
  const plan = await buildPassiveChildLaunch({
    encodedTarget,
    environment: process.env,
    launchEvidence: createRootEvidenceProvider({ encodedTarget }),
    verifyPane: async (target) => {
      const pane = await herdr.getPane(target.pane.paneId);
      return (
        pane.status === "found" &&
        pane.pane.pane_id === target.pane.paneId &&
        pane.pane.terminal_id === target.pane.terminalId &&
        pane.pane.workspace_id === target.pane.workspaceId &&
        pane.pane.tab_id === target.pane.tabId
      );
    },
    consumeLaunch: async (encoded, expected) =>
      (await consumeLauncherTarget(encoded, expected)) !== undefined,
    discover: (version) => Service.discover({ version }),
    inspect: async (endpoint) => {
      const client = OpenCode.make({
        baseUrl: endpoint.url,
        headers: Service.headers(endpoint as Endpoint),
      });
      const info = await client.server.info({ signal: AbortSignal.timeout(5_000) });
      return { pid: info.pid, version: info.version, urls: info.urls };
    },
  });
  if (!plan) {
    process.stderr.write("[herdr-child-panes] Passive child launch denied.\n");
    return 1;
  }

  return await new Promise<number>((resolveExit) => {
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      resolveExit(code);
    };
    const child = spawn(plan.command, [...plan.args], {
      env: { ...plan.environment },
      stdio: "inherit",
    });
    child.once("error", () => {
      process.stderr.write("[herdr-child-panes] OpenCode child process failed.\n");
      finish(1);
    });
    child.once("exit", (code, signal) => {
      finish(code ?? (signal ? 128 : 1));
    });
  });
}

const invokedPath = process.argv[1];
if (invokedPath && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  void main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.stderr.write("[herdr-child-panes] Passive child launch failed.\n");
      process.exitCode = 1;
    });
}
