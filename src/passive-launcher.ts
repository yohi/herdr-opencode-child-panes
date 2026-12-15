import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OpenCode } from "@opencode/client/promise";
import { type Endpoint, Service } from "@opencode/client/service";
import {
  resolveVerifiedChildExecutable,
  terminateUnverifiedChild,
  verifySpawnedExecutable,
} from "./child-executable.js";
import { createTypedHerdrClient } from "./herdr-client.js";
import { buildPassiveChildLaunch } from "./passive-launcher-core.js";
import { consumeLauncherTarget } from "./passive-replay.js";
import { createRootEvidenceProvider } from "./root-evidence.js";
import {
  DIAGNOSTIC_CHILD_CORRELATION_ENV,
  DIAGNOSTIC_INSTANCE_ENV,
  DIAGNOSTIC_ROOT_CORRELATION_ENV,
  createRuntimeDiagnostics,
} from "./runtime-diagnostics.js";

function explicitlyEnabled(value: string | undefined): boolean {
  return (
    value !== undefined &&
    value.trim() === value &&
    ["1", "true", "yes"].includes(value.toLowerCase())
  );
}

function diagnosticCorrelation(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d{0,15}$/.test(value)) return;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

async function main(): Promise<number> {
  const correlation = {
    rootCorrelation: diagnosticCorrelation(process.env[DIAGNOSTIC_ROOT_CORRELATION_ENV]),
    childCorrelation: diagnosticCorrelation(process.env[DIAGNOSTIC_CHILD_CORRELATION_ENV]),
  };
  const diagnostics = createRuntimeDiagnostics({
    enabled: explicitlyEnabled(process.env.HERDR_CHILD_PANES_DEBUG),
    runtimeInstanceId: process.env[DIAGNOSTIC_INSTANCE_ENV],
    rootCorrelation: correlation.rootCorrelation,
    childCorrelation: correlation.childCorrelation,
  });
  const diagnosticMetadata =
    correlation.childCorrelation === undefined
      ? {}
      : { childCorrelation: correlation.childCorrelation };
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
    // Only the kernel-attested image of the authenticated service process may
    // carry the credential; anything else fails the launch closed.
    resolveExecutable: async (server) => {
      const executable = await resolveVerifiedChildExecutable({
        server,
        parentEnvironment: process.env,
      });
      diagnostics.record(
        "launcher.attestation",
        executable ? "executable-resolved" : "executable-denied",
        diagnosticMetadata,
      );
      if (!executable) {
        process.stderr.write(
          "[herdr-child-panes] Child executable attestation failed; launch denied.\n",
        );
      }
      return executable;
    },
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
  diagnostics.record("launcher.plan", plan ? "accepted" : "rejected", diagnosticMetadata);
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
    diagnostics.record("launcher.child", "spawned", diagnosticMetadata);
    child.once("error", () => {
      diagnostics.record("launcher.child", "spawn-failed", diagnosticMetadata);
      process.stderr.write("[herdr-child-panes] OpenCode child process failed.\n");
      finish(1);
    });
    child.once("exit", (code, signal) => {
      diagnostics.record("launcher.child", "exited", {
        ...diagnosticMetadata,
        ...(code === null ? {} : { count: code }),
        flag: signal !== null,
      });
      finish(code ?? (signal ? 128 : 1));
    });
    // Re-bind the spawned image to the verified executable; kill on any
    // mismatch or unverifiable result so an unverified program never keeps
    // holding the credential.
    void verifySpawnedExecutable(child, plan.command).then((check) => {
      diagnostics.record(
        "launcher.attestation",
        check === "match"
          ? "spawned-match"
          : check === "mismatch"
            ? "spawned-mismatch"
            : check === "exited"
              ? "spawned-exited"
              : "spawned-unverifiable",
        diagnosticMetadata,
      );
      if (!terminateUnverifiedChild(child, check)) return;
      process.stderr.write(
        "[herdr-child-panes] Child executable verification failed; terminated.\n",
      );
      finish(1);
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
