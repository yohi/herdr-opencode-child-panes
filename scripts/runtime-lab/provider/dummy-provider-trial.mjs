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
let rootToolCalls = 0;
let childResponses = 0;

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
  const candidates = [...description.matchAll(/^\s*[-*]\s*([a-z][a-z0-9_-]{0,31})\s*:/gm)].map(
    (match) => match[1],
  );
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
  const toolResultPresent = messages.some(
    (message) => message?.role === "tool" || message?.tool_call_id,
  );
  const { isRoot, isChild } = classifyCurrentTurn(messages, { rootMarker, childMarker });
  const currentUser = [...messages].reverse().find((message) => message?.role === "user");
  const currentText = JSON.stringify(currentUser ?? {});
  const isWarmup = currentText.includes(warmupMarker);
  const isPreflight = currentText.includes("ISSUE68_251_PREFLIGHT");
  const kind = isRoot
    ? toolResultPresent
      ? "root-after-tool"
      : "root-acceptance"
    : isChild
      ? "child"
      : isPreflight
        ? "preflight"
        : isWarmup
          ? "warmup"
          : "unknown";
  const contract = (isRoot || isPreflight) && !toolResultPresent ? toolContract(body) : undefined;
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

  if (isRoot && !toolResultPresent) {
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
    rootToolCalls += 1;
    if (rootToolCalls !== 1) {
      log("duplicate-tool-call-blocked", { count: rootToolCalls });
      const result = responseBody(body, {
        role: "assistant",
        content: "The designated child call was already used.",
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }
    const args = JSON.stringify({
      agent: contract.agent,
      description: "Issue 68 isolated child acceptance",
      prompt: `${childMarker}: remain active briefly, then return the exact text CHILD_WORK_COMPLETE without invoking any tools.`,
    });
    const call = {
      id: `call_251_${requestId.slice(0, 12)}`,
      type: "function",
      function: { name: "subagent", arguments: args },
    };
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write(
        `data: ${JSON.stringify({ id: `chatcmpl-${requestId}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: call.id, type: "function", function: { name: call.function.name, arguments: args } }] }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: `chatcmpl-${requestId}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "issue68-dummy", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    } else {
      const result = responseBody(
        body,
        { role: "assistant", content: null, tool_calls: [call] },
        "tool_calls",
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    }
    log("response-completed", {
      kind,
      finishReason: "tool_calls",
      toolName: "subagent",
      argumentKeys: ["agent", "description", "prompt"],
    });
    return;
  }

  if (isChild) {
    childResponses += 1;
    const started = Date.now();
    const total = Math.max(0, holdMs);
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
    : toolResultPresent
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
