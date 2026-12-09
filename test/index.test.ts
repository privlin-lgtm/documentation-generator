import { describe, expect, it } from "vitest";
import * as docgen from "../src/index.js";
import type { ClaudeReadmeEnhancerOptions, MessagesClient } from "../src/index.js";

describe("public exports", () => {
  it("exports the enhancer's default model and option types", () => {
    const options: ClaudeReadmeEnhancerOptions = { model: docgen.DEFAULT_MODEL };
    const client: MessagesClient | undefined = options.client;
    expect(docgen.DEFAULT_MODEL).toBe("claude-sonnet-5-5");
    expect(client).toBeUndefined();
  });
});
