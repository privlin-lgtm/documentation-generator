import Anthropic from "@anthropic-ai/sdk";
import type { ProjectStructure } from "../types.js";
import type { ReadmeEnhancer } from "./enhancer.interface.js";

/** Model the --llm rewrite calls unless --model says otherwise. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

/**
 * Room for a long README. 16000 stays under the SDK's limit for a
 * non-streaming request; a reply that still hits it is rejected below.
 */
const MAX_TOKENS = 16000;

/** The part of the Anthropic client the enhancer uses, so tests can pass a fake. */
export type MessagesClient = { messages: Pick<Anthropic["messages"], "create"> };

export interface ClaudeReadmeEnhancerOptions {
  /** Defaults to the ANTHROPIC_API_KEY environment variable. Ignored when `client` is given. */
  apiKey?: string;
  /** Defaults to DEFAULT_MODEL. */
  model?: string;
  /** A ready client to use instead of building one from `apiKey`. */
  client?: MessagesClient;
}

function summarizeStructureForPrompt(structure: ProjectStructure): string {
  const parts: string[] = [`Languages: ${structure.languages.join(", ")}`];
  for (const mod of structure.modules) {
    const classNames = mod.classes.map((c) => c.name);
    const fnNames = mod.functions.map((f) => f.name);
    if (classNames.length === 0 && fnNames.length === 0 && !mod.docstring) continue;
    parts.push(
      [
        `Module: ${mod.filePath}`,
        mod.docstring ? `Docstring: ${mod.docstring}` : null,
        classNames.length ? `Classes: ${classNames.join(", ")}` : null,
        fnNames.length ? `Functions: ${fnNames.join(", ")}` : null,
      ]
        .filter(Boolean)
        .join("\n")
    );
  }
  return parts.join("\n\n");
}

/** Uses the Claude API to rewrite the static README draft with clearer prose. Requires ANTHROPIC_API_KEY. */
export class ClaudeReadmeEnhancer implements ReadmeEnhancer {
  private client: MessagesClient;
  private model: string;

  /** Accepts an options object, or a bare API key string as in earlier versions. */
  constructor(options: ClaudeReadmeEnhancerOptions | string = {}) {
    const opts = typeof options === "string" ? { apiKey: options } : options;
    this.model = opts.model ?? DEFAULT_MODEL;

    if (opts.client) {
      this.client = opts.client;
      return;
    }
    const key = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!key) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. Set it in your environment or pass --api-key to enable LLM enhancement."
      );
    }
    this.client = new Anthropic({ apiKey: key });
  }

  async enhanceReadme(structure: ProjectStructure, staticDraft: string): Promise<string> {
    const structureSummary = summarizeStructureForPrompt(structure);

    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: MAX_TOKENS,
      messages: [
        {
          role: "user",
          content: [
            "You are improving a README.md that was auto-generated from static code analysis.",
            "Rewrite it to be clearer and more useful, while staying accurate to the provided code structure.",
            "Keep all real information (installation, structure, API highlights). Do not invent features, dependencies, or behavior that isn't evidenced by the code structure below.",
            "Return only the final Markdown for the README, with no commentary.",
            "",
            "## Code structure summary",
            structureSummary || "(no classes or functions were found)",
            "",
            "## Static draft to improve",
            staticDraft,
          ].join("\n"),
        },
      ],
    });

    // Anything but a natural finish (max_tokens = cut off mid-README, refusal,
    // ...) must not be written as the README; the CLI falls back to the draft.
    if (response.stop_reason !== "end_turn") {
      throw new Error(
        `Claude did not finish the README (stop_reason: ${response.stop_reason ?? "unknown"}).`
      );
    }

    const textBlock = response.content.find((block) => block.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      throw new Error("Claude response did not contain text content.");
    }
    return textBlock.text.trim();
  }
}
