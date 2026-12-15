import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { classifyCurrentTurn } from "./provider-classification.mjs";

const port = Number(process.env.DUMMY_PROVIDER_PORT ?? "8765");
const holdMs = Number(process.env.DUMMY_CHILD_HOLD_MS ?? "16000");
const logPath = process.env.DUMMY_PROVIDER_LOG ?? "/evidence/provider-runtime.jsonl";
const rootMarker = "ISSUE68_251_ROOT_CHILD_ACCEPTANCE";
const childMarker = "ISSUE68_251_CHILD_WORK";
const warmupMarker = "ISSUE68_251_WARMUP";
const parallelMarker = "ISSUE68_251_MAX2_PARALLEL";
// Optional, deterministic per-Child hold for the MAX=2 lifecycle scenario.
const staggerMarker = "ISSUE68_251_MAX2_STAGGER";
// After both parallel Children return, the Root starts exactly one replacement Child.
const replaceMarker = "ISSUE68_251_MAX2_REPLACE";
const staggeredHoldMs = [12_000, 45_000];
const replacementHoldMs = 8_000;
const maxHoldMs = 120_000;
let childResponses = 0;
const rootRequests = new Map();

await mkdir(dirname(logPath), { recursive: true });

function log(event, fields = {}) {
  const row = { at: new Date().toISOString(), event, ...fields };
  void appendFile(logPath, `${JSON.stringify(row)}\n`, { mode: 0o600 });
}

function toolContract(body) {
  const available = Array.isArray(body.tools) ? body.tools : [];
  const selected = available.find((item) => item?.function?.name === "subagent");
  if (!selected)
    return { ok: false, names: available.map((item) => item?.function?.name).filter(Boolean) };
  const schema = selected.function.parameters ?? selected.function.input_schema ?? {};
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key) => typeof key === "string")
    : [];
  const properties =
    schema.properties && typeof schema.properties === "object"
      ? Object.keys(schema.properties)
      : [];
  const description =
    typeof selected.function.description === "string" ? selected.function.description : "";
  const candidates = description.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^[ \t]*[-*][ \t]*([a-z][a-z0-9_-]{0,31})[ \t]*:/);
    return match ? [match[1]] : [];
  });
  const agent = candidates.includes("general") ? "general" : candidates[0];
  const ok =
    ["agent", "description", "prompt"].every((key) => required.includes(key)) &&
    properties.includes("agent") &&
    Boolean(agent);
  return {
    ok,
    names: available.map((item) => item?.function?.name).filter(Boolean),
    required,
    properties,
    agent,
  };
}

function responseBody(body, message, finishReason = "stop") {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: typeof body.model === "string" ? body.model : "issue68-dummy",
    choices: [{ index: 0, message, finish_reason: finishReason }],
  };
}

function sendSse(res, body, chunks, finishReason = "stop") {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  });
  res.write(
    `data: ${JSON.stringify({ id: `chatcmpl-${randomUUID()}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}\n\n`,
  );
  return chunks;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", provider: "issue68-dummy" }));
    return;
  }
  if (req.method !== "POST" || url.pathname !== "/v1/chat/completions") {
    res.writeHead(404);
    res.end();
    return;
  }

  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) {
      res.writeHead(413);
      res.end();
      return;
    }
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const {
    isRoot,
    isChild,
    currentUser,
    currentUserIndex,
    hasAllToolResults,
    matchedToolResultIds,
    currentToolCallIds,
  } = classifyCurrentTurn(messages, { rootMarker, childMarker });
  const currentText = JSON.stringify(currentUser ?? {});
  const isWarmup = currentText.includes(warmupMarker);
  const isPreflight = currentText.includes("ISSUE68_251_PREFLIGHT");
  const rootId =
    body.metadata?.root_id ??
    body.session_id ??
    body.conversation_id ??
    JSON.stringify(messages[0] ?? currentUser ?? {});
  const turnId = currentUser?.id ?? `${currentUserIndex}:${JSON.stringify(currentUser ?? {})}`;
  const rootRequestKey = `${rootId}:${turnId}`;
  const kind = isRoot
    ? hasAllToolResults
      ? "root-after-tool"
      : "root-acceptance"
    : isChild
      ? "child"
      : isPreflight
        ? "preflight"
        : isWarmup
          ? "warmup"
          : "unknown";
  const contract = (isRoot || isPreflight) && !hasAllToolResults ? toolContract(body) : undefined;
  const requestId = randomUUID();
  log("request", {
    requestHash: requestId.slice(0, 16),
    kind,
    stream: body.stream === true,
    modelPresent: typeof body.model === "string",
    markerDetected: isChild || isRoot || isWarmup || isPreflight,
    toolNames:
      contract?.names ??
      (Array.isArray(body.tools)
        ? body.tools.map((item) => item?.function?.name).filter(Boolean)
        : []),
    requiredKeys: contract?.required,
    propertyKeys: contract?.properties,
    contractValid: contract?.ok,
  });

  if (isRoot && !hasAllToolResults) {
    if (!contract?.ok) {
      log("contract-rejected", {
        kind,
        toolNames: contract?.names ?? [],
        requiredKeys: contract?.required ?? [],
        propertyKeys: contract?.properties ?? [],
      });
      res.writeHead(422, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ error: { message: "2.5.1 subagent tool contract preflight failed" } }),
      );
      return;
    }
    const parallelScenario =
      currentText.includes(parallelMarker) ||
      (body.metadata?.scenario === "max2-parallel" &&
        Number(body.metadata?.child_count ?? 1) === 2);
    const allowedChildCount = parallelScenario ? 2 : 1;
    let calls = rootRequests.get(rootRequestKey);
    if (!calls) {
      calls = Array.from({ length: allowedChildCount }, (_, index) => {
        const args = JSON.stringify({
          agent: contract.agent,
          description:
            allowedChildCount === 2
              ? `Issue 68 isolated parallel child ${index + 1} of 2`
              : "Issue 68 isolated child acceptance",
          prompt: `${childMarker}: child ${index + 1};${
            parallelScenario && currentText.includes(staggerMarker)
              ? ` hold_ms=${staggeredHoldMs[index]};`
              : ""
          } remain active briefly, then return the exact text CHILD_WORK_COMPLETE without invoking any tools.`,
        });
        return {
          id: `call_251_${requestId.slice(0, 12)}_${index + 1}`,
          type: "function",
          function: { name: "subagent", arguments: args },
        };
      });
      rootRequests.set(rootRequestKey, calls);
    }
    const pendingCalls = calls.filter((call) => !matchedToolResultIds.includes(call.id));
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      for (const [index, call] of pendingCalls.entries()) {
        res.write(
          `data: ${JSON.stringify({ id: `chatcmpl-${requestId}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: { role: index === 0 ? "assistant" : undefined, tool_calls: [{ index, id: call.id, type: "function", function: { name: call.function.name, arguments: call.function.arguments } }] }, finish_reason: null }] })}\n\n`,
        );
      }
      res.write(
        `data: ${JSON.stringify({ id: `chatcmpl-${requestId}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    } else {
      const result = responseBody(
        body,
        { role: "assistant", content: null, tool_calls: pendingCalls },
        "tool_calls",
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    }
    log("response-completed", {
      kind,
      finishReason: "tool_calls",
      toolNames: pendingCalls.map((call) => call.function.name),
      toolCallCount: pendingCalls.length,
    });
    return;
  }

  const replacementDue =
    isRoot &&
    hasAllToolResults &&
    currentText.includes(replaceMarker) &&
    currentToolCallIds.length === 2 &&
    toolContract(body).ok;
  if (replacementDue) {
    const contract = toolContract(body);
    const call = {
      id: `call_251_${requestId.slice(0, 12)}_3`,
      type: "function",
      function: {
        name: "subagent",
        arguments: JSON.stringify({
          agent: contract.agent,
          description: "Issue 68 isolated replacement child",
          prompt: `${childMarker}: child 3; hold_ms=${replacementHoldMs}; remain active briefly, then return the exact text CHILD_WORK_COMPLETE without invoking any tools.`,
        }),
      },
    };
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      const created = Math.floor(Date.now() / 1000);
      const model = body.model ?? "issue68-dummy";
      const id = `chatcmpl-${requestId}`;
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: call.id, type: "function", function: call.function }] }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          responseBody(
            body,
            { role: "assistant", content: null, tool_calls: [call] },
            "tool_calls",
          ),
        ),
      );
    }
    log("response-completed", {
      kind: "root-replacement",
      finishReason: "tool_calls",
      toolNames: ["subagent"],
      toolCallCount: 1,
    });
    return;
  }

  if (isChild) {
    childResponses += 1;
    const started = Date.now();
    const requestedHold = /hold_ms=(\d{1,6})/.exec(currentText)?.[1];
    const total = Math.min(
      maxHoldMs,
      Math.max(0, requestedHold === undefined ? holdMs : Number(requestedHold)),
    );
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      const id = `chatcmpl-${requestId}`;
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}\n\n`,
      );
      const interval = 1_000;
      let keepaliveCount = 0;
      while (Date.now() - started < total) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(interval, total - (Date.now() - started))),
        );
        keepaliveCount += 1;
        const chunk = {
          id,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? "issue68-dummy",
          choices: [
            {
              index: 0,
              delta: { content: "Working on the isolated child task. " },
              finish_reason: null,
            },
          ],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        log("child-stream-keepalive", {
          kind: "child",
          stream: true,
          elapsedMs: Date.now() - started,
          keepaliveCount,
        });
      }
      const end = {
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? "issue68-dummy",
        choices: [{ index: 0, delta: { content: "CHILD_WORK_COMPLETE" }, finish_reason: null }],
      };
      res.write(`data: ${JSON.stringify(end)}\n\n`);
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    } else {
      await new Promise((resolve) => setTimeout(resolve, total));
      const result = responseBody(body, { role: "assistant", content: "CHILD_WORK_COMPLETE" });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    }
    log("response-completed", {
      kind: "child",
      finishReason: "stop",
      elapsedMs: Date.now() - started,
      childResponseCount: childResponses,
    });
    return;
  }

  const content = isWarmup
    ? "WARMUP_READY"
    : hasAllToolResults
      ? "ROOT_CHILD_WORKFLOW_COMPLETE"
      : "DUMMY_PROVIDER_READY";
  if (body.stream === true) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    const id = `chatcmpl-${requestId}`;
    const created = Math.floor(Date.now() / 1000);
    const model = body.model ?? "issue68-dummy";
    const chunk = (delta, finishReason = null) => ({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
    res.write(`data: ${JSON.stringify(chunk({ role: "assistant" }))}\n\n`);
    res.write(`data: ${JSON.stringify(chunk({ content }, "stop"))}\n\n`);
    res.end("data: [DONE]\n\n");
    log("response-completed", { kind, finishReason: "stop" });
    return;
  }
  const result = responseBody(body, { role: "assistant", content });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(result));
  log("response-completed", { kind, finishReason: "stop" });
});

server.listen(port, "127.0.0.1", () =>
  log("listening", { port, loopback: true, runId: process.env.ISSUE68_RUN_ID ?? "unset" }),
);
