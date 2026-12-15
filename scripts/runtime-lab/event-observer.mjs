import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { Service } from "/opt/herdr-issue68-runtime-lab/node_modules/@opencode/client/dist/promise/service.js";

const path = process.env.EVENT_OBSERVER_PATH ?? "/evidence/opencode-events-runtime.jsonl";
const runId = process.env.ISSUE68_RUN_ID ?? "issue68-op251-h094-lifecycle-20261214";
const trialDirectory = process.env.ISSUE68_WORKDIR ?? "/work";
const watched = [
  "session.created",
  "session.deleted",
  "session.status",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
];

function hash(value) {
  return createHash("sha256").update(`${runId}\0${value}`).digest("hex").slice(0, 16);
}

const endpoint = await Service.discover({ version: "2.5.1" });
if (!endpoint) throw new Error("matching service endpoint unavailable");
const eventUrl = new URL("/api/event", endpoint.url);
for (const type of watched) eventUrl.searchParams.append("types", type);
const response = await fetch(eventUrl, {
  headers: Service.headers(endpoint),
});
if (!response.ok || !response.body)
  throw new Error(`event stream unavailable: HTTP ${response.status}`);
console.log(`event-stream=connected status=${response.status}`);

let pending = "";
for await (const chunk of response.body) {
  pending += new TextDecoder().decode(chunk, { stream: true });
  const lines = pending.split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    let event;
    try {
      event = JSON.parse(line.slice(6));
    } catch {
      continue;
    }
    if (!watched.includes(event.type)) continue;
    const data = event.data && typeof event.data === "object" ? event.data : {};
    const location = data.location && typeof data.location === "object" ? data.location : {};
    const status = data.status && typeof data.status === "object" ? data.status : {};
    const record = {
      at: new Date().toISOString(),
      type: event.type,
      sessionHash: typeof data.sessionID === "string" ? hash(data.sessionID) : undefined,
      parentPresent: typeof data.parentID === "string" && data.parentID.length > 0,
      parentHash: typeof data.parentID === "string" ? hash(data.parentID) : undefined,
      directoryMatchesTrial: location.directory === trialDirectory,
      statusType: typeof status.type === "string" ? status.type : undefined,
      reason: typeof data.reason === "string" ? data.reason : undefined,
    };
    await appendFile(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }
}
