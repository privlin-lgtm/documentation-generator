import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MessagesClient } from "../src/enhancers/claude-enhancer.js";
import type { ScannedModule } from "../src/types.js";

type MessageCreateParams = Parameters<MessagesClient["messages"]["create"]>[0];

/** Writes `files` into a fresh temp dir, runs `fn`, then deletes the dir. */
export async function withTempDir(
  files: Record<string, string>,
  fn: (dir: string, paths: Record<string, string>) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "docgen-"));
  const paths: Record<string, string> = {};
  try {
    for (const [name, content] of Object.entries(files)) {
      const filePath = path.join(dir, name);
      await writeFile(filePath, content, "utf8");
      paths[name] = filePath;
    }
    await fn(dir, paths);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Builds a ScannedModule fixture with sensible defaults for generator tests. */
export function makeModule(overrides: Partial<ScannedModule> = {}): ScannedModule {
  return {
    filePath: "/project/module.py",
    docstring: null,
    imports: [],
    classes: [],
    functions: [],
    language: "python",
    ...overrides,
  };
}

/** A canned Anthropic Messages API reply, shaped like the real response body. */
export function fakeMessage(reply: { stop_reason: string; text?: string; model?: string }) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: reply.model ?? "claude-sonnet-5-5",
    stop_reason: reply.stop_reason,
    stop_sequence: null,
    content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }],
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}

/** A stand-in for the Anthropic client that records each request and returns `fakeMessage(reply)`. */
export function fakeMessagesClient(reply: { stop_reason: string; text?: string }) {
  const calls: MessageCreateParams[] = [];
  const client = {
    messages: {
      create: async (params: MessageCreateParams) => {
        calls.push(params);
        return fakeMessage({ ...reply, model: params.model });
      },
    },
  } as unknown as MessagesClient;
  return { client, calls };
}
