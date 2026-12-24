import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram, type ProgramDeps } from "../src/cli.js";
import { GENERATED_MARKER } from "../src/core/generated-marker.js";
import { findPythonExecutable } from "../src/parsers/python/python-parser.js";
import { fakeMessagesClient, withTempDir } from "./helpers.js";

// A cold Python start can blow past vitest's 5 s default on a slow CI runner.
const PYTHON_TEST_TIMEOUT_MS = 30_000;

function pythonAvailable(): boolean {
  try {
    findPythonExecutable();
    return true;
  } catch {
    return false;
  }
}

function run(args: string[], deps?: ProgramDeps) {
  // Commander's convention: argv[0]=exec, argv[1]=script, argv[2..]=actual args.
  return createProgram(deps).parseAsync(["node", "docgen", ...args]);
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

const HAND_WRITTEN = "# My carefully written README\n";

describe("docgen generate (CLI)", () => {
  it("writes README.md and namespaced-free API docs for a single-language project", async () => {
    await withTempDir(
      {
        "index.js": [
          "/**",
          " * Demo module.",
          " */",
          "/**",
          " * Adds two numbers.",
          " * @param {number} a",
          " * @param {number} b",
          " * @returns {number}",
          " */",
          "export function add(a, b) {",
          "  return a + b;",
          "}",
          "",
        ].join("\n"),
      },
      async (dir) => {
        await run(["generate", dir, "--lang", "javascript"]);

        const readme = await readFile(path.join(dir, "README.md"), "utf8");
        expect(readme).toContain("Demo module.");
        expect(readme).toContain("npm install");
        expect(readme).toContain("function add(a: number, b: number): number");

        const apiIndex = await readFile(path.join(dir, "docs/api/index.md"), "utf8");
        expect(apiIndex).toContain("[index](./modules/index.md)");

        const moduleDoc = await readFile(path.join(dir, "docs/api/modules/index.md"), "utf8");
        expect(moduleDoc).toContain("Adds two numbers.");
      }
    );
  });

  it("uses package.json for the description when the code has no docstring", async () => {
    await withTempDir(
      {
        "package.json": JSON.stringify({ name: "demo", description: "Demo from package.json." }),
        "index.js": "export function add(a, b) {\n  return a + b;\n}\n",
      },
      async (dir) => {
        await run(["generate", dir, "--lang", "javascript"]);

        const readme = await readFile(path.join(dir, "README.md"), "utf8");
        expect(readme).toContain("Demo from package.json.");
        expect(readme).toContain("npm install");
        expect(readme).not.toMatch(/todo/i);
      }
    );
  });

  it("rejects --readme-only combined with --api-only and writes nothing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--readme-only", "--api-only"]);

      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("mutually exclusive"));
      await expect(readFile(path.join(dir, "README.md"), "utf8")).rejects.toThrow();
    });
  });

  it("--readme-only skips API docs; --api-only skips the README", async () => {
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--readme-only"]);
      await expect(readFile(path.join(dir, "README.md"), "utf8")).resolves.toBeTruthy();
      await expect(readFile(path.join(dir, "docs/api/index.md"), "utf8")).rejects.toThrow();
    });

    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--api-only"]);
      await expect(readFile(path.join(dir, "README.md"), "utf8")).rejects.toThrow();
      await expect(readFile(path.join(dir, "docs/api/index.md"), "utf8")).resolves.toBeTruthy();
    });
  });

  it("--check reports drift without writing, then reports up to date after a real run", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await withTempDir({ "a.js": "export function f() { return 1; }\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--check"]);
      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("out of date"));
      await expect(readFile(path.join(dir, "README.md"), "utf8")).rejects.toThrow();

      process.exitCode = 0;
      await run(["generate", dir, "--lang", "javascript"]);
      await run(["generate", dir, "--lang", "javascript", "--check"]);
      expect(process.exitCode).toBe(0);
    });
  });

  it("--check reports the real error for an output path it can't read, not drift", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await mkdir(path.join(dir, "docs/api/index.md"), { recursive: true });

      await run(["generate", dir, "--lang", "javascript", "--check"]);

      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("EISDIR"));
      expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining("out of date"));
    });
  });

  describe("--check with leftover module pages", () => {
    const TWO_MODULES = {
      "a.js": "export function a() {}\n",
      "b.js": "export function b() {}\n",
    };

    it("fails and names the page of a deleted module, without deleting it", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await withTempDir(TWO_MODULES, async (dir) => {
        const leftover = path.join(dir, "docs/api/modules/b.md");
        await run(["generate", dir, "--lang", "javascript"]);
        await rm(path.join(dir, "b.js"));
        await run(["generate", dir, "--lang", "javascript"]);

        await run(["generate", dir, "--lang", "javascript", "--check"]);

        expect(process.exitCode).toBe(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("1 leftover page(s)"));
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(leftover));
        expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining("would change"));
        await expect(readFile(leftover, "utf8")).resolves.toContain("Source: `b.js`");
      });
    });

    it("reports pages left at the old path once pages move into per-language folders", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await withTempDir({ "a.js": "export function a() {}\n" }, async (dir) => {
        const args = ["generate", dir, "--lang", "javascript,typescript"];
        await run(args);
        await writeFile(path.join(dir, "c.ts"), "export function c() {}\n");
        await run(args);

        await run([...args, "--check"]);

        expect(process.exitCode).toBe(1);
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining(path.join(dir, "docs/api/modules/a.md"))
        );
        expect(errorSpy).not.toHaveBeenCalledWith(
          expect.stringContaining(path.join(dir, "docs/api/modules/javascript/a.md"))
        );
      });
    });

    it("reports a leftover page inside a per-language folder", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const files = { ...TWO_MODULES, "c.ts": "export function c() {}\n" };
      await withTempDir(files, async (dir) => {
        const args = ["generate", dir, "--lang", "javascript,typescript"];
        await run(args);
        await rm(path.join(dir, "b.js"));
        await run(args);

        await run([...args, "--check"]);

        expect(process.exitCode).toBe(1);
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining(path.join(dir, "docs/api/modules/javascript/b.md"))
        );
      });
    });

    it("ignores pages of a language this run doesn't scan while their source exists", async () => {
      const files = {
        "a.js": "export function a() {}\n",
        "c.ts": "export function c() {}\n",
      };
      await withTempDir(files, async (dir) => {
        await run(["generate", dir, "--lang", "typescript"]);
        await run(["generate", dir, "--lang", "javascript"]);

        await run(["generate", dir, "--lang", "javascript", "--check"]);

        expect(process.exitCode).toBe(0);
      });
    });

    it("doesn't call the page of a module that fails to parse a leftover", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await withTempDir(TWO_MODULES, async (dir) => {
        await run(["generate", dir, "--lang", "javascript"]);
        await writeFile(path.join(dir, "b.js"), "export function b( {\n");

        await run(["generate", dir, "--lang", "javascript", "--check"]);

        expect(process.exitCode).toBe(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("would change"));
        expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining("leftover"));
      });
    });

    it("finds a leftover page checked out with CRLF line endings", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await withTempDir(TWO_MODULES, async (dir) => {
        const leftover = path.join(dir, "docs/api/modules/b.md");
        await run(["generate", dir, "--lang", "javascript"]);
        await rm(path.join(dir, "b.js"));
        await run(["generate", dir, "--lang", "javascript"]);
        const page = await readFile(leftover, "utf8");
        await writeFile(leftover, page.replaceAll("\n", "\r\n"));

        await run(["generate", dir, "--lang", "javascript", "--check"]);

        expect(process.exitCode).toBe(1);
      });
    });

    it("ignores hand-written pages in the modules folder", async () => {
      await withTempDir(TWO_MODULES, async (dir) => {
        await run(["generate", dir, "--lang", "javascript"]);
        const modulesDir = path.join(dir, "docs/api/modules");
        await writeFile(path.join(modulesDir, "guide.md"), "# Guide\n\nStart here.\n");
        await writeFile(path.join(modulesDir, "b-notes.md"), "# `b`\n\nNotes about `b.js`.\n");

        await run(["generate", dir, "--lang", "javascript", "--check"]);

        expect(process.exitCode).toBe(0);
      });
    });

    it("ignores leftover pages with --readme-only", async () => {
      await withTempDir(TWO_MODULES, async (dir) => {
        await run(["generate", dir, "--lang", "javascript"]);
        await rm(path.join(dir, "b.js"));
        await run(["generate", dir, "--lang", "javascript"]);

        await run(["generate", dir, "--lang", "javascript", "--check", "--readme-only"]);

        expect(process.exitCode).toBe(0);
      });
    });
  });

  it.skipIf(!pythonAvailable())(
    "merges Python and JavaScript modules when scanning both languages",
    async () => {
      await withTempDir(
        {
          "app.py":
            '"""Backend."""\ndef add(a: int, b: int) -> int:\n    """Adds."""\n    return a + b\n',
          "index.js": "export function render() { return 'ok'; }\n",
        },
        async (dir) => {
          await run(["generate", dir, "--lang", "python,javascript"]);

          const readme = await readFile(path.join(dir, "README.md"), "utf8");
          expect(readme).toContain("pip install -r requirements.txt");
          expect(readme).toContain("npm install");
          expect(readme).toContain("def add(");
          expect(readme).toContain("function render()");

          const pyDoc = await readFile(path.join(dir, "docs/api/modules/python/app.md"), "utf8");
          expect(pyDoc).toContain("Adds.");
          const jsDoc = await readFile(
            path.join(dir, "docs/api/modules/javascript/index.md"),
            "utf8"
          );
          expect(jsDoc).toContain("function render()");
        }
      );
    },
    PYTHON_TEST_TIMEOUT_MS
  );

  it.skipIf(!pythonAvailable())(
    "scans JavaScript, TypeScript and Python together with --lang auto",
    async () => {
      await withTempDir(
        {
          "app.py": 'def add(a: int, b: int) -> int:\n    """Adds."""\n    return a + b\n',
          "index.js": "export function render() { return 'ok'; }\n",
          "index.ts": [
            "/**",
            " * Typed inventory API.",
            " */",
            "/** Tracks stock. */",
            "export class Stock {",
            "  /** Adds stock. */",
            "  add(sku: string, qty: number = 1): void {}",
            "}",
            "",
            "/** Looks up a SKU. */",
            "export async function find(sku: string): Promise<Stock | null> {",
            "  return null;",
            "}",
            "",
          ].join("\n"),
          "globals.d.ts": "declare function hidden(): void;\n",
        },
        async (dir) => {
          await run(["generate", dir, "--lang", "auto"]);

          const readme = await readFile(path.join(dir, "README.md"), "utf8");
          expect(readme).toContain("Typed inventory API.");
          expect(readme).toContain("### JavaScript / TypeScript");
          expect(readme.match(/npm install/g)).toHaveLength(1);
          expect(readme).toContain("async function find(sku: string): Promise<Stock | null>");
          expect(readme).toContain("def add(");
          expect(readme).toContain("function render()");
          expect(readme).not.toContain("globals.d.ts");

          const tsDoc = await readFile(
            path.join(dir, "docs/api/modules/typescript/index.md"),
            "utf8"
          );
          expect(tsDoc).toContain("class `Stock`");
          expect(tsDoc).toContain("`add(sku: string, qty: number = 1): void`");
          expect(tsDoc).toContain("Looks up a SKU.");

          const apiIndex = await readFile(path.join(dir, "docs/api/index.md"), "utf8");
          expect(apiIndex).toContain("[typescript/index](./modules/typescript/index.md)");
          expect(apiIndex).toContain("[javascript/index](./modules/javascript/index.md)");
          expect(apiIndex).toContain("[python/app](./modules/python/app.md)");
        }
      );
    },
    PYTHON_TEST_TIMEOUT_MS
  );

  it.skipIf(!pythonAvailable())(
    "uses the detected package manager and leads with the main language",
    async () => {
      await withTempDir(
        {
          "package.json": JSON.stringify({ name: "shop" }),
          "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
          "requirements.txt": "requests\n",
          "seed.py": 'def seed() -> None:\n    """Seeds data."""\n',
          "index.js": "export function render() { return 'ok'; }\n",
          "cart.ts": "export function total(prices: number[]): number { return 0; }\n",
          "api.ts": "export function fetchCart(id: string): void {}\n",
        },
        async (dir) => {
          await run(["generate", dir, "--lang", "auto"]);

          const readme = await readFile(path.join(dir, "README.md"), "utf8");
          const install = readme.slice(
            readme.indexOf("## Installation"),
            readme.indexOf("## Project Structure")
          );
          expect(install).toBe(
            [
              "## Installation",
              "",
              "### JavaScript / TypeScript",
              "",
              "```bash",
              "pnpm install",
              "```",
              "",
              "### Python",
              "",
              "```bash",
              "pip install -r requirements.txt",
              "```",
              "",
              "",
            ].join("\n")
          );
          expect(readme).not.toMatch(/^npm install$/m);
        }
      );
    },
    PYTHON_TEST_TIMEOUT_MS
  );

  it("reports an error and exits 1 for an unsupported language", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "cobol"]);
      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('No parser registered for language "cobol"')
      );
    });
  });
});

describe("docgen generate (CLI): safe README writes", () => {
  it("refuses to overwrite a hand-written README.md, writes nothing, and exits 1", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir(
      { "a.js": "export function f() {}\n", "README.md": HAND_WRITTEN },
      async (dir) => {
        await run(["generate", dir, "--lang", "javascript"]);

        expect(process.exitCode).toBe(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--force"));
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("earlier docgen version"));
        expect(await readFile(path.join(dir, "README.md"), "utf8")).toBe(HAND_WRITTEN);
        await expect(readFile(path.join(dir, "docs/api/index.md"), "utf8")).rejects.toThrow();
      }
    );
  });

  it("--force overwrites a hand-written README.md", async () => {
    await withTempDir(
      { "a.js": "export function f() {}\n", "README.md": HAND_WRITTEN },
      async (dir) => {
        await run(["generate", dir, "--lang", "javascript", "--force"]);

        expect(process.exitCode).toBe(0);
        const readme = await readFile(path.join(dir, "README.md"), "utf8");
        expect(readme).not.toContain("My carefully written README");
        expect(readme.startsWith(GENERATED_MARKER)).toBe(true);
      }
    );
  });

  it("regenerates a README.md that docgen wrote earlier without needing --force", async () => {
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript"]);
      const first = await readFile(path.join(dir, "README.md"), "utf8");
      expect(first.startsWith(GENERATED_MARKER)).toBe(true);

      await writeFile(path.join(dir, "b.js"), "export function g() {}\n", "utf8");
      await run(["generate", dir, "--lang", "javascript"]);

      expect(process.exitCode).toBe(0);
      expect(await readFile(path.join(dir, "README.md"), "utf8")).toContain("function g()");
    });
  });

  it("--api-only leaves a hand-written README.md alone and still writes API docs", async () => {
    await withTempDir(
      { "a.js": "export function f() {}\n", "README.md": HAND_WRITTEN },
      async (dir) => {
        await run(["generate", dir, "--lang", "javascript", "--api-only"]);

        expect(process.exitCode).toBe(0);
        expect(await readFile(path.join(dir, "README.md"), "utf8")).toBe(HAND_WRITTEN);
        await expect(readFile(path.join(dir, "docs/api/index.md"), "utf8")).resolves.toBeTruthy();
      }
    );
  });
});

describe("docgen generate (CLI): --llm", () => {
  for (const stopReason of ["max_tokens", "refusal"]) {
    it(`keeps the static README when Claude stops with ${stopReason}`, async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      await withTempDir(
        { "a.js": "/** Demo module. */\nexport function f() {}\n" },
        async (dir) => {
          const { client, calls } = fakeMessagesClient({
            stop_reason: stopReason,
            text: "# Partial READ",
          });
          await run(["generate", dir, "--lang", "javascript", "--llm"], {
            anthropicClient: client,
          });

          expect(calls).toHaveLength(1);
          const readme = await readFile(path.join(dir, "README.md"), "utf8");
          expect(readme).not.toContain("Partial READ");
          expect(readme).toContain("function f()");
          expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("falling back"));
        }
      );
    });
  }

  it("passes --model through to Claude and defaults to claude-sonnet-5-5", async () => {
    const { client, calls } = fakeMessagesClient({ stop_reason: "end_turn", text: "# Enhanced" });
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--llm"], { anthropicClient: client });
      await run(["generate", dir, "--lang", "javascript", "--llm", "--model", "claude-opus-5-5"], {
        anthropicClient: client,
      });
    });

    expect(calls.map((c) => c.model)).toEqual(["claude-sonnet-5-5", "claude-opus-5-5"]);
  });

  it("does not call Claude when a hand-written README.md means nothing will be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, calls } = fakeMessagesClient({ stop_reason: "end_turn", text: "# Enhanced" });
    await withTempDir(
      { "a.js": "export function f() {}\n", "README.md": HAND_WRITTEN },
      async (dir) => {
        await run(["generate", dir, "--lang", "javascript", "--llm"], { anthropicClient: client });

        expect(process.exitCode).toBe(1);
        expect(calls).toHaveLength(0);
      }
    );
  });

  it("rejects --check combined with --llm, because LLM output differs every run", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--check", "--llm"]);

      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--check"));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--llm"));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--check --api-only"));
    });
  });

  it("warns that --api-key exposes the key in shell history and the process list", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--llm", "--api-key", "sk-test"], {
        anthropicClient: fakeMessagesClient({ stop_reason: "end_turn", text: "# Enhanced" }).client,
      });
    });

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("ANTHROPIC_API_KEY"));
  });

  it("still warns about --api-key without --llm, and says the key is ignored", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--api-key", "sk-test"]);
    });

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("ANTHROPIC_API_KEY"));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("ignored without --llm"));
  });

  it("rejects an empty --model", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--llm", "--model", " "]);

      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--model"));
      await expect(readFile(path.join(dir, "README.md"), "utf8")).rejects.toThrow();
    });
  });

  it("warns that --model is ignored without --llm", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await withTempDir({ "a.js": "export function f() {}\n" }, async (dir) => {
      await run(["generate", dir, "--lang", "javascript", "--model", "claude-opus-5-5"]);
    });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("--model is ignored without --llm")
    );
  });
});

describe("docgen generate (CLI): project path", () => {
  it("fails without writing anything when the project path doesn't exist", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({}, async (dir) => {
      const missing = path.join(dir, "typo-dir");

      await run(["generate", missing, "--lang", "javascript"]);

      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("not a directory"));
      await expect(readdir(missing)).rejects.toThrow();
    });
  });

  it("fails when the project path is a file", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await withTempDir({ "a.js": "" }, async (dir) => {
      await run(["generate", path.join(dir, "a.js"), "--lang", "javascript"]);

      expect(process.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("not a directory"));
    });
  });
});
