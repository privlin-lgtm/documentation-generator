import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { ClaudeReadmeEnhancer } from "../src/enhancers/claude-enhancer.js";
import type { ProjectStructure } from "../src/types.js";
import { fakeMessage, fakeMessagesClient as fakeClient, makeModule } from "./helpers.js";

const structure: ProjectStructure = {
  rootDir: "/project",
  languages: ["python"],
  modules: [makeModule({ docstring: "Demo module." })],
};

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

  it("by default sends claude-sonnet-5-5 with max_tokens 16000 through the real SDK on the current API version (no network)", async () => {
    const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(
        JSON.stringify(fakeMessage({ stop_reason: "end_turn", text: "# Wire README" })),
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
