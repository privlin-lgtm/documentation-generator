#!/usr/bin/env node
import { Command } from "commander";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pc from "picocolors";
import { scanProject } from "./core/project-scanner.js";
import { readProjectMetadata } from "./core/project-metadata.js";
import { generateStaticReadme } from "./generators/readme-generator.js";
import { generateApiDocs, generateApiIndex } from "./generators/api-doc-generator.js";
import { ClaudeReadmeEnhancer, DEFAULT_MODEL } from "./enhancers/claude-enhancer.js";
import type { ReadmeEnhancer } from "./enhancers/enhancer.interface.js";
import { hasGeneratedMarker, withGeneratedMarker } from "./core/generated-marker.js";
import { supportedLanguages } from "./parsers/registry.js";

interface PlannedWrite {
  filePath: string;
  content: string;
}

/** Seams for tests. Production code uses the defaults. */
export interface ProgramDeps {
  createEnhancer?: (options: { apiKey?: string; model: string }) => ReadmeEnhancer;
}

const defaultCreateEnhancer: NonNullable<ProgramDeps["createEnhancer"]> = (options) =>
  new ClaudeReadmeEnhancer(options);

/** "auto" scans every registered language; a comma-separated list scans exactly those. */
function resolveLanguages(langOpt: string): string[] {
  if (langOpt === "auto") return supportedLanguages();
  return langOpt
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function fileMatches(filePath: string, expectedContent: string): Promise<boolean> {
  try {
    return (await readFile(filePath, "utf8")) === expectedContent;
  } catch {
    return false;
  }
}

/** Builds a fresh CLI program. Exported (rather than a module-level singleton)
 * so tests can invoke isolated runs without option state leaking between them. */
export function createProgram(deps: ProgramDeps = {}): Command {
  const createEnhancer = deps.createEnhancer ?? defaultCreateEnhancer;
  const program = new Command();

  program
    .name("docgen")
    .description("Scans a project's source code and generates README and API documentation.")
    .version("0.1.0");

  program
    .command("generate")
    .description("Scan a project and generate README.md and docs/api/*.md")
    .argument("<projectPath>", "path to the project to scan")
    .option(
      "-l, --lang <languages>",
      `comma-separated languages to scan, or "auto" to scan all supported languages (${supportedLanguages().join(", ")})`,
      "auto"
    )
    .option("-o, --out <dir>", "output directory for API docs", "docs/api")
    .option("--llm", "enhance the README using the Claude API (requires ANTHROPIC_API_KEY)", false)
    .option(
      "--api-key <key>",
      "Anthropic API key (overrides ANTHROPIC_API_KEY env var; prefer the env var, since a flag shows up in shell history and the process list)"
    )
    .option("--model <model>", "Claude model used by --llm", DEFAULT_MODEL)
    .option("--force", "overwrite an existing README.md even if docgen did not generate it", false)
    .option("--readme-only", "only generate README.md", false)
    .option("--api-only", "only generate API docs", false)
    .option(
      "--check",
      "compare generated docs against what's on disk and exit 1 on drift, without writing anything",
      false
    )
    .action(async (projectPath: string, opts) => {
      if (opts.apiOnly && opts.readmeOnly) {
        console.error(
          pc.red("--readme-only and --api-only are mutually exclusive; pass at most one.")
        );
        process.exitCode = 1;
        return;
      }

      if (opts.check && opts.llm) {
        console.error(
          pc.red(
            "--check and --llm can't be combined: LLM output differs on every run, so the check could never pass."
          )
        );
        process.exitCode = 1;
        return;
      }

      if (opts.apiKey) {
        console.warn(
          pc.yellow(
            "Warning: --api-key leaves the key in your shell history and the process list. Prefer setting ANTHROPIC_API_KEY."
          )
        );
      }

      try {
        const languages = resolveLanguages(opts.lang);
        console.log(pc.cyan(`Scanning ${path.resolve(projectPath)} (${languages.join(", ")})...`));
        const structure = await scanProject(projectPath, languages);
        console.log(pc.dim(`Found ${structure.modules.length} module(s).`));

        const writes: PlannedWrite[] = [];

        if (!opts.apiOnly) {
          const metadata = await readProjectMetadata(structure.rootDir);
          let readme = generateStaticReadme(structure, metadata);

          if (opts.llm) {
            try {
              console.log(pc.cyan("Enhancing README with Claude..."));
              const enhancer = createEnhancer({ apiKey: opts.apiKey, model: opts.model });
              readme = await enhancer.enhanceReadme(structure, readme);
            } catch (err) {
              console.warn(
                pc.yellow(
                  `LLM enhancement failed, falling back to static README: ${(err as Error).message}`
                )
              );
            }
          }

          writes.push({
            filePath: path.join(structure.rootDir, "README.md"),
            content: withGeneratedMarker(readme),
          });
        }

        if (!opts.readmeOnly) {
          const apiFiles = generateApiDocs(structure);
          const outDir = path.resolve(structure.rootDir, opts.out);
          const modulesDir = "modules";

          for (const file of apiFiles) {
            writes.push({
              filePath: path.join(outDir, modulesDir, file.relativePath),
              content: file.content,
            });
          }
          writes.push({
            filePath: path.join(outDir, "index.md"),
            content: generateApiIndex(apiFiles, modulesDir),
          });
        }

        if (opts.check) {
          const drifted: string[] = [];
          for (const write of writes) {
            if (!(await fileMatches(write.filePath, write.content))) drifted.push(write.filePath);
          }

          if (drifted.length > 0) {
            console.error(
              pc.red(
                `Docs are out of date (${drifted.length}/${writes.length} file(s) would change):`
              )
            );
            for (const filePath of drifted) console.error(pc.red(`  ${filePath}`));
            process.exitCode = 1;
          } else {
            console.log(pc.green(`Docs are up to date (checked ${writes.length} file(s)).`));
          }
          return;
        }

        // Never replace a README a person wrote: only one docgen generated
        // (it starts with the marker) is overwritten, unless --force.
        if (!opts.apiOnly && !opts.force) {
          const readmePath = path.join(structure.rootDir, "README.md");
          const existing = await readIfExists(readmePath);
          if (existing !== null && !hasGeneratedMarker(existing)) {
            console.error(
              pc.red(
                `${readmePath} exists and was not generated by docgen, so it was left alone and nothing was written. ` +
                  "Re-run with --force to overwrite it, or use --api-only to generate only the API docs."
              )
            );
            process.exitCode = 1;
            return;
          }
        }

        for (const write of writes) {
          await mkdir(path.dirname(write.filePath), { recursive: true });
          await writeFile(write.filePath, write.content, "utf8");
          console.log(pc.green(`Wrote ${write.filePath}`));
        }
      } catch (err) {
        console.error(pc.red((err as Error).message));
        process.exitCode = 1;
      }
    });

  return program;
}

const isMainModule = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  createProgram().parse();
}
