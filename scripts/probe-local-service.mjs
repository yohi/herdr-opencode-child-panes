// Read-only probe of the existing registered service; never print secrets.
import { execFileSync } from "node:child_process";
import { OpenCode, isUnauthorizedError } from "@opencode/client/promise";
import { Service } from "@opencode/client/service";

const version = process.argv[2] ?? "2.4.2";
const report = {
  expectedVersion: version,
  herdrEnvironment:
    ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_SOCKET_PATH"].every(
      (key) => Boolean(process.env[key]) && process.env[key].trim() === process.env[key],
    ) &&
    (process.env.HERDR_SESSION === undefined ||
      (process.env.HERDR_SESSION !== "" &&
        process.env.HERDR_SESSION.trim() === process.env.HERDR_SESSION)),
  herdrSessionKind: process.env.HERDR_SESSION === undefined ? "default" : "explicit",
  herdrVersion: null,
  herdrProtocol: null,
  registeredService: "unknown",
  credential: "unknown",
  anonymous: "not-run",
  authenticated: "not-run",
  serverVersion: null,
  result: "NOT_VERIFIED",
};

function localUrl(value) {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      return;
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (
      host === "localhost" ||
      host === "::1" ||
      (/^127(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host) &&
        host.split(".").every((part) => Number(part) <= 255))
    )
      return url;
  } catch {
    // Malformed endpoints are never contacted.
  }
}

async function probe(url, auth) {
  try {
    const client = OpenCode.make({
      baseUrl: url.href,
      headers: Service.headers({ url: url.href, ...(auth ? { auth } : {}) }),
    });
    const info = await client.server.info({ signal: AbortSignal.timeout(3000) });
    return { kind: "ok", info };
  } catch (error) {
    return { kind: isUnauthorizedError(error) ? "unauthorized" : "error" };
  }
}

async function run() {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return;
  try {
    const status = execFileSync("herdr", ["status", "server"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    report.herdrVersion = /^version:\s*(\d+\.\d+\.\d+)\s*$/m.exec(status)?.[1] ?? null;
    const protocol = /^private_protocol:\s*(\d+)\s*$/m.exec(status)?.[1];
    report.herdrProtocol = protocol ? Number(protocol) : null;
  } catch {
    // Missing status is evidence unavailable.
  }
  const endpoint = await Service.discover({ version });
  if (!endpoint) {
    report.registeredService = "missing";
    return;
  }
  const url = localUrl(endpoint.url);
  if (!url) {
    report.registeredService = "non-loopback-or-invalid";
    return;
  }
  report.registeredService = "loopback";
  report.credential = endpoint.auth?.password ? "present" : "missing";
  const anonymous = await probe(url, undefined);
  report.anonymous = anonymous.kind;
  if (anonymous.kind !== "unauthorized" || report.credential !== "present") return;
  const authenticated = await probe(url, endpoint.auth);
  report.authenticated = authenticated.kind;
  if (authenticated.kind !== "ok") return;
  const info = authenticated.info;
  report.serverVersion =
    typeof info.version === "string" && /^\d+\.\d+\.\d+$/.test(info.version) ? info.version : null;
  if (
    info.version !== version ||
    !Number.isSafeInteger(info.pid) ||
    info.pid <= 0 ||
    localUrl(info.urls?.[0])?.href !== url.href
  ) {
    report.authenticated = "identity-mismatch";
    return;
  }
  if (report.herdrEnvironment && report.herdrVersion === "0.9.4" && report.herdrProtocol === 22) {
    report.result = "READ_ONLY_AUTH_OBSERVATION_PASS";
  }
}

try {
  await run();
} catch {
  // No raw exception: it may contain endpoint credentials.
  report.result = "NOT_VERIFIED";
}
console.log(JSON.stringify(report, null, 2));
if (report.result !== "READ_ONLY_AUTH_OBSERVATION_PASS") process.exitCode = 1;
