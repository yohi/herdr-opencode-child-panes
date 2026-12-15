import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const providerPath = join(process.cwd(), "scripts/runtime-lab/provider/dummy-provider-trial.mjs");
const rootMarker = "ISSUE68_251_ROOT_CHILD_ACCEPTANCE";
const childMarker = "ISSUE68_251_CHILD_WORK";
const tool = {
  type: "function",
  function: {
    name: "subagent",
    description: "- general: General-purpose subagent",
    parameters: {
      type: "object",
      required: ["agent", "description", "prompt"],
      properties: {
        agent: { type: "string" },
        description: { type: "string" },
        prompt: { type: "string" },
      },
    },
  },
};

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};
type CompletionMessage = { content: string | null; tool_calls?: ToolCall[] };
type CompletionResult = {
  choices: Array<{ message: CompletionMessage; finish_reason: string }>;
};
type StreamChunk = {
  choices: Array<{ delta: { tool_calls?: ToolCall[] }; finish_reason: string | null }>;
};

let provider: ChildProcess;
let baseUrl: string;
let evidenceDir: string;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForProvider(): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (provider.exitCode !== null) throw new Error("Dummy Provider exited during startup");
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error("Dummy Provider did not become healthy");
}

function rootMessages(text = rootMarker) {
  return [{ role: "user", content: text }];
}

async function completion(
  messages: Array<Record<string, unknown>>,
  options: {
    stream?: boolean;
    rootId?: string;
    scenario?: string;
    childCount?: number;
    toolDescription?: string;
    expectedStatus?: number;
  } = {},
): Promise<CompletionResult | StreamChunk[]> {
  const response = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "local-dummy",
      messages,
      tools: [
        {
          ...tool,
          function: {
            ...tool.function,
            description: options.toolDescription ?? tool.function.description,
          },
        },
      ],
      stream: options.stream ?? false,
      metadata: {
        root_id: options.rootId ?? "root-default",
        scenario: options.scenario ?? "max1",
        child_count: options.childCount ?? 1,
      },
    }),
  });
  expect(response.status).toBe(options.expectedStatus ?? 200);
  if (!options.stream) return response.json() as Promise<CompletionResult>;
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as StreamChunk);
}

function toolCalls(result: CompletionResult | StreamChunk[]): ToolCall[] {
  if (Array.isArray(result)) {
    return result.flatMap((chunk) => chunk.choices?.[0]?.delta?.tool_calls ?? []);
  }
  return result.choices?.[0]?.message?.tool_calls ?? [];
}

function completionMessage(result: CompletionResult | StreamChunk[]): CompletionMessage {
  if (Array.isArray(result)) throw new Error("Expected a non-streaming completion");
  const message = result.choices[0]?.message;
  if (!message) throw new Error("Provider returned no completion message");
  return message;
}

describe("Dummy Provider HTTP response contract", () => {
  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    evidenceDir = await mkdtemp(join(tmpdir(), "issue68-provider-test-"));
    provider = spawn(process.execPath, [providerPath], {
      env: {
        ...process.env,
        DUMMY_PROVIDER_PORT: String(port),
        DUMMY_PROVIDER_LOG: join(evidenceDir, "provider.jsonl"),
        DUMMY_CHILD_HOLD_MS: "0",
      },
      stdio: "ignore",
    });
    await waitForProvider();
  });

  afterAll(async () => {
    provider?.kill("SIGTERM");
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it("emits a Native Subagent Tool Call for a history-free Root request", async () => {
    expect(toolCalls(await completion(rootMessages(), { rootId: "empty-history" }))).toHaveLength(
      1,
    );
  });

  it("rejects an Agent bullet that is split across lines", async () => {
    const result = await completion(rootMessages(), {
      rootId: "split-agent-description",
      toolDescription: "-\n general: malformed split bullet",
      expectedStatus: 422,
    });

    expect(toolCalls(result)).toHaveLength(0);
  });

  it("does not let a previous Turn's Tool Result suppress a new Root Tool Call", async () => {
    const messages = [
      { role: "user", content: "old request" },
      {
        role: "assistant",
        tool_calls: [{ id: "old-call", type: "function", function: { name: "subagent" } }],
      },
      { role: "tool", tool_call_id: "old-call", content: "done" },
      { role: "user", content: rootMarker },
    ];
    expect(toolCalls(await completion(messages, { rootId: "past-tool" }))).toHaveLength(1);
  });

  it("completes only after a Tool Result matches the current Turn's Tool Call", async () => {
    const first = await completion(rootMessages(), { rootId: "matched-result" });
    const call = toolCalls(first)[0];
    const result = await completion(
      [
        ...rootMessages(),
        { role: "assistant", tool_calls: [{ ...call, function: { ...call.function } }] },
        { role: "tool", tool_call_id: call.id, content: "CHILD_WORK_COMPLETE" },
      ],
      { rootId: "matched-result" },
    );
    expect(completionMessage(result).content).toBe("ROOT_CHILD_WORKFLOW_COMPLETE");
  });

  it("does not treat an unrelated Tool Call ID as completion", async () => {
    const result = await completion(
      [
        ...rootMessages(),
        { role: "assistant", tool_calls: [{ id: "expected-call", type: "function" }] },
        { role: "tool", tool_call_id: "unrelated-call", content: "done" },
      ],
      { rootId: "unrelated-result" },
    );
    expect(toolCalls(result)).toHaveLength(1);
  });

  it("does not consume Root Child allowance for warmup or preflight", async () => {
    const warmup = await completion([{ role: "user", content: "ISSUE68_251_WARMUP" }], {
      rootId: "warmup",
    });
    expect(completionMessage(warmup).content).toBe("WARMUP_READY");
    const preflight = await completion([{ role: "user", content: "ISSUE68_251_PREFLIGHT" }], {
      rootId: "preflight",
    });
    expect(completionMessage(preflight).content).toBe("DUMMY_PROVIDER_READY");
    expect(toolCalls(await completion(rootMessages(), { rootId: "after-warmup" }))).toHaveLength(1);
  });

  it("replays the same Tool Call for a duplicate request instead of creating another Child", async () => {
    const request = rootMessages();
    const first = toolCalls(await completion(request, { rootId: "duplicate" }))[0];
    const retry = toolCalls(await completion(request, { rootId: "duplicate" }))[0];
    expect(retry.id).toBe(first.id);
  });

  it("allows a subsequent Child for a new Root request", async () => {
    const first = toolCalls(await completion(rootMessages(), { rootId: "sequential-a" }));
    const second = toolCalls(await completion(rootMessages(), { rootId: "sequential-b" }));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0].id).not.toBe(first[0].id);
  });

  it("allows a new Child Turn in the same Root without exceeding MAX=1", async () => {
    const first = toolCalls(
      await completion(rootMessages(), { rootId: "same-root-sequential" }),
    )[0];
    const second = toolCalls(
      await completion(
        [
          ...rootMessages(),
          { role: "assistant", tool_calls: [first] },
          { role: "tool", tool_call_id: first.id, content: "CHILD_WORK_COMPLETE" },
          { role: "user", content: `${rootMarker}: next designated child` },
        ],
        { rootId: "same-root-sequential" },
      ),
    );
    expect(second).toHaveLength(1);
    expect(second[0].id).not.toBe(first.id);
  });

  it("keeps distinct Root request state independent", async () => {
    const [first, second] = await Promise.all([
      completion(rootMessages(), { rootId: "independent-a" }),
      completion(rootMessages(), { rootId: "independent-b" }),
    ]);
    expect(toolCalls(first)).toHaveLength(1);
    expect(toolCalls(second)).toHaveLength(1);
  });

  it("emits only the configured two parallel Child Tool Calls", async () => {
    const messages = rootMessages();
    const options = {
      rootId: "parallel-two",
      scenario: "max2-parallel",
      childCount: 2,
    };
    const calls = toolCalls(await completion(messages, options));
    expect(calls).toHaveLength(2);
    const partial = await completion(
      [
        ...messages,
        { role: "assistant", tool_calls: calls },
        { role: "tool", tool_call_id: calls[0].id, content: "CHILD_WORK_COMPLETE" },
      ],
      options,
    );
    expect(toolCalls(partial)).toHaveLength(1);
    expect(toolCalls(partial)[0].id).toBe(calls[1].id);
    const complete = await completion(
      [
        ...messages,
        { role: "assistant", tool_calls: calls },
        ...calls.map((call) => ({
          role: "tool",
          tool_call_id: call.id,
          content: "CHILD_WORK_COMPLETE",
        })),
      ],
      options,
    );
    expect(completionMessage(complete).content).toBe("ROOT_CHILD_WORKFLOW_COMPLETE");
  });

  it("selects the bounded MAX=2 scenario from the Root request marker", async () => {
    const result = await completion(rootMessages(`${rootMarker} ISSUE68_251_MAX2_PARALLEL`), {
      rootId: "parallel-marker",
    });
    expect(toolCalls(result)).toHaveLength(2);
  });

  it("staggers the two Child holds and starts one replacement Child only when requested", async () => {
    const text = `${rootMarker} ISSUE68_251_MAX2_PARALLEL ISSUE68_251_MAX2_STAGGER ISSUE68_251_MAX2_REPLACE`;
    const messages = rootMessages(text);
    const calls = toolCalls(await completion(messages, { rootId: "stagger" }));
    expect(calls).toHaveLength(2);
    const prompts = calls.map((call) => JSON.parse(call.function.arguments).prompt as string);
    expect(prompts[0]).toContain("hold_ms=12000");
    expect(prompts[1]).toContain("hold_ms=45000");

    const results = [
      ...messages,
      { role: "assistant", tool_calls: calls },
      ...calls.map((call) => ({
        role: "tool",
        tool_call_id: call.id,
        content: "CHILD_WORK_COMPLETE",
      })),
    ];
    const replacement = toolCalls(await completion(results, { rootId: "stagger" }));
    expect(replacement).toHaveLength(1);
    expect(JSON.parse(replacement[0].function.arguments).prompt).toContain("hold_ms=8000");

    const done = await completion(
      [
        ...results,
        { role: "assistant", tool_calls: replacement },
        { role: "tool", tool_call_id: replacement[0].id, content: "CHILD_WORK_COMPLETE" },
      ],
      { rootId: "stagger" },
    );
    expect(toolCalls(done)).toHaveLength(0);
    expect(completionMessage(done).content).toBe("ROOT_CHILD_WORKFLOW_COMPLETE");
  });

  it("never adds a replacement Child without the explicit marker", async () => {
    const messages = rootMessages(`${rootMarker} ISSUE68_251_MAX2_PARALLEL`);
    const calls = toolCalls(await completion(messages, { rootId: "no-replace" }));
    const done = await completion(
      [
        ...messages,
        { role: "assistant", tool_calls: calls },
        ...calls.map((call) => ({
          role: "tool",
          tool_call_id: call.id,
          content: "CHILD_WORK_COMPLETE",
        })),
      ],
      { rootId: "no-replace" },
    );
    expect(toolCalls(done)).toHaveLength(0);
  });

  it("caps unspecified or oversized scenarios at one Child Tool Call", async () => {
    const max1 = toolCalls(
      await completion(rootMessages(), {
        rootId: "max1-cap",
        scenario: "max1",
        childCount: 99,
      }),
    );
    const unspecified = toolCalls(
      await completion(rootMessages(), {
        rootId: "unspecified-cap",
        scenario: "unrecognized",
        childCount: 2,
      }),
    );
    expect(max1).toHaveLength(1);
    expect(unspecified).toHaveLength(1);
  });

  it("does not recursively create a Subagent from a Child request", async () => {
    const result = await completion([{ role: "user", content: childMarker }], {
      rootId: "child-no-recursion",
    });
    expect(toolCalls(result)).toHaveLength(0);
    expect(completionMessage(result).content).toBe("CHILD_WORK_COMPLETE");
  });

  it("preserves Tool Call contracts in both streaming and non-streaming responses", async () => {
    const normal = toolCalls(
      await completion(rootMessages(), { rootId: "non-streaming", stream: false }),
    );
    const streamed = toolCalls(
      await completion(rootMessages(), { rootId: "streaming", stream: true }),
    );
    expect(normal).toHaveLength(1);
    expect(streamed).toHaveLength(1);
    expect(JSON.parse(normal[0].function.arguments)).toMatchObject({
      agent: "general",
      prompt: expect.stringContaining(childMarker),
    });
    expect(JSON.parse(streamed[0].function.arguments)).toMatchObject({
      agent: "general",
      prompt: expect.stringContaining(childMarker),
    });
  });
});
