import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import {
  ClaudeReadmeEnhancer,
  DEFAULT_MODEL,
  type MessagesClient,
} from "../src/enhancers/claude-enhancer.js";
import type { ProjectStructure } from "../src/types.js";
import { makeModule } from "./helpers.js";

const structure: ProjectStructure = {
  rootDir: "/project",
  languages: ["python"],
  modules: [makeModule({ docstring: "Demo module." })],
};

type CreateParams = Parameters<MessagesClient["messages"]["create"]>[0];

/** A stand-in for the Anthropic client that records each request and returns a canned reply. */
function fakeClient(reply: { stop_reason: string; text?: string }) {
  const calls: CreateParams[] = [];
  const client = {
    messages: {
      create: async (params: CreateParams) => {
        calls.push(params);
        return {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: params.model,
          stop_reason: reply.stop_reason,
          stop_sequence: null,
          content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }],
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
    },
  } as unknown as MessagesClient;
  return { client, calls };
}

describe("ClaudeReadmeEnhancer", () => {
  it("returns the trimmed README text when Claude finishes normally", async () => {
    const { client } = fakeClient({ stop_reason: "end_turn", text: "  # Better README\n\n" });
    const enhancer = new ClaudeReadmeEnhancer({ client });

    await expect(enhancer.enhanceReadme(structure, "# Draft")).resolves.toBe("# Better README");
  });

  it("throws instead of returning a README that was cut off at max_tokens", async () => {
    const { client } = fakeClient({ stop_reason: "max_tokens", text: "# Half a READ" });
    const enhancer = new ClaudeReadmeEnhancer({ client });

    await expect(enhancer.enhanceReadme(structure, "# Draft")).rejects.toThrow(/max_tokens/);
  });

  it("throws when Claude refuses", async () => {
    const { client } = fakeClient({ stop_reason: "refusal" });
    const enhancer = new ClaudeReadmeEnhancer({ client });

    await expect(enhancer.enhanceReadme(structure, "# Draft")).rejects.toThrow(/refusal/);
  });

  it("asks for up to 16000 output tokens so a large README is not truncated", async () => {
    const { client, calls } = fakeClient({ stop_reason: "end_turn", text: "# ok" });
    await new ClaudeReadmeEnhancer({ client }).enhanceReadme(structure, "# Draft");

    expect(calls[0].max_tokens).toBe(16000);
  });

  it("calls claude-sonnet-5-5 by default", async () => {
    const { client, calls } = fakeClient({ stop_reason: "end_turn", text: "# ok" });
    await new ClaudeReadmeEnhancer({ client }).enhanceReadme(structure, "# Draft");

    expect(DEFAULT_MODEL).toBe("claude-sonnet-5-5");
    expect(calls[0].model).toBe("claude-sonnet-5-5");
  });

  it("calls the model it is given", async () => {
    const { client, calls } = fakeClient({ stop_reason: "end_turn", text: "# ok" });
    await new ClaudeReadmeEnhancer({ client, model: "claude-opus-5-5" }).enhanceReadme(
      structure,
      "# Draft"
    );

    expect(calls[0].model).toBe("claude-opus-5-5");
  });

  it("still accepts a bare API key string, as before", () => {
    expect(() => new ClaudeReadmeEnhancer("sk-test")).not.toThrow();
  });

  it("sends the request through the real SDK on the current API version (no network)", async () => {
    const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-5",
          stop_reason: "end_turn",
          stop_sequence: null,
          content: [{ type: "text", text: "# Wire README" }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };
    const client = new Anthropic({ apiKey: "sk-test", fetch: fakeFetch, maxRetries: 0 });

    const readme = await new ClaudeReadmeEnhancer({ client }).enhanceReadme(structure, "# Draft");

    expect(readme).toBe("# Wire README");
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toMatch(/\/v1\/messages$/);
    expect(requests[0].body.model).toBe("claude-sonnet-5-5");
    expect(requests[0].body.max_tokens).toBe(16000);
    expect(requests[0].headers.get("anthropic-version")).toBe("2026-10-21");
  });
});
