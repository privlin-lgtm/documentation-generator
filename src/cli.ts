#!/usr/bin/env node
import { Command } from "commander";
import fg from "fast-glob";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pc from "picocolors";
import { scanProject } from "./core/project-scanner.js";
import { readProjectMetadata } from "./core/project-metadata.js";
import { generateStaticReadme } from "./generators/readme-generator.js";
import {
  generateApiDocs,
  generateApiIndex,
  generatedPageSource,
  type ApiDocFile,
} from "./generators/api-doc-generator.js";
import {
  ClaudeReadmeEnhancer,
  DEFAULT_MODEL,
  type MessagesClient,
} from "./enhancers/claude-enhancer.js";
import { hasGeneratedMarker, withGeneratedMarker } from "./core/generated-marker.js";
import { fileExists, readOptional } from "./core/fs-utils.js";
import { supportedLanguages } from "./parsers/registry.js";

interface PlannedWrite {
  filePath: string;
  content: string;
}

export interface ProgramDeps {
  anthropicClient?: MessagesClient;
}

/** "auto" scans every registered language; a comma-separated list scans exactly those. */
function resolveLanguages(langOpt: string): string[] {
  if (langOpt === "auto") return supportedLanguages();
  return langOpt
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function fileMatches(filePath: string, expectedContent: string): Promise<boolean> {
  return (await readOptional(filePath)) === expectedContent;
}

async function findLeftoverPages(
  rootDir: string,
  modulesDir: string,
  apiFiles: ApiDocFile[]
): Promise<string[]> {
  const currentPages = new Set(apiFiles.map((file) => file.relativePath));
  const documentedSources = new Set(
    apiFiles.map((file) => generatedPageSource(file.relativePath, file.content))
  );
  const pages = await fg(["*.md", ...supportedLanguages().map((lang) => `${lang}/*.md`)], {
    cwd: modulesDir,
  });

  const leftovers: string[] = [];
  for (const page of pages.sort()) {
    if (currentPages.has(page)) continue;
    const filePath = path.join(modulesDir, page);
    const content = await readOptional(filePath);
    const source = content === null ? null : generatedPageSource(page, content);
    if (source === null) continue;

    const moved = documentedSources.has(source);
    if (moved || !(await fileExists(path.join(rootDir, source)))) leftovers.push(filePath);
  }
  return leftovers;
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    return (await stat(dirPath)).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

function fail(message: string): void {
  console.error(pc.red(message));
  process.exitCode = 1;
}

function failWithFiles(message: string, filePaths: string[]): void {
  fail(message);
  for (const filePath of filePaths) console.error(pc.red(`  ${filePath}`));
}

/** Builds a fresh CLI program. Exported (rather than a module-level singleton)
 * so tests can invoke isolated runs without option state leaking between them. */
export function createProgram(deps: ProgramDeps = {}): Command {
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
    .action(async (projectPath: string, opts, command: Command) => {
      if (opts.apiOnly && opts.readmeOnly) {
        return fail("--readme-only and --api-only are mutually exclusive; pass at most one.");
      }

      if (opts.check && opts.llm) {
        return fail(
          "--check and --llm can't be combined: LLM output differs on every run, so the check could never pass. " +
            "To check a project whose README was written with --llm, run --check --api-only."
        );
      }

      if (!opts.model.trim()) {
        return fail("--model needs a model name, e.g. claude-sonnet-5-5.");
      }

      if (command.getOptionValueSource("model") === "cli" && !opts.llm) {
        console.warn(pc.yellow("Warning: --model is ignored without --llm."));
      }

      if (opts.apiKey) {
        console.warn(
          pc.yellow(
            "Warning: --api-key leaves the key in your shell history and the process list. Prefer setting ANTHROPIC_API_KEY." +
              (opts.llm ? "" : " The key is ignored without --llm.")
          )
        );
      }

      try {
        const rootDir = path.resolve(projectPath);
        if (!(await isDirectory(rootDir))) {
          return fail(`${rootDir} is not a directory. Pass the path of the project to scan.`);
        }
        const readmePath = path.join(rootDir, "README.md");

        if (!opts.apiOnly && !opts.check && !opts.force) {
          const existing = await readOptional(readmePath);
          if (existing !== null && !hasGeneratedMarker(existing)) {
            return fail(
              `${readmePath} exists and was not generated by docgen, so it was left alone and nothing was written. ` +
                "Re-run with --force to overwrite it (also needed once for a README an earlier docgen version wrote, before it added the marker), " +
                "or use --api-only to generate only the API docs."
            );
          }
        }

        const languages = resolveLanguages(opts.lang);
        console.log(pc.cyan(`Scanning ${rootDir} (${languages.join(", ")})...`));
        const structure = await scanProject(projectPath, languages);
        console.log(pc.dim(`Found ${structure.modules.length} module(s).`));

        const writes: PlannedWrite[] = [];
        const apiFiles = opts.readmeOnly ? [] : generateApiDocs(structure);
        const outDir = path.resolve(structure.rootDir, opts.out);
        const modulesDir = "modules";

        if (!opts.apiOnly) {
          const metadata = await readProjectMetadata(structure.rootDir);
          let readme = generateStaticReadme(structure, metadata);

          if (opts.llm) {
            try {
              console.log(pc.cyan("Enhancing README with Claude..."));
              const enhancer = new ClaudeReadmeEnhancer({
                apiKey: opts.apiKey,
                model: opts.model,
                client: deps.anthropicClient,
              });
              readme = await enhancer.enhanceReadme(structure, readme);
            } catch (err) {
              console.warn(
                pc.yellow(
                  `LLM enhancement failed, falling back to static README: ${(err as Error).message}`
                )
              );
            }
          }

          writes.push({ filePath: readmePath, content: withGeneratedMarker(readme) });
        }

        if (!opts.readmeOnly) {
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
          const leftovers = opts.readmeOnly
            ? []
            : await findLeftoverPages(structure.rootDir, path.join(outDir, modulesDir), apiFiles);

          if (drifted.length > 0) {
            failWithFiles(
              `Docs are out of date (${drifted.length}/${writes.length} file(s) would change):`,
              drifted
            );
          }
          if (leftovers.length > 0) {
            failWithFiles(
              `Docs are out of date (${leftovers.length} leftover page(s) for deleted or moved modules; ` +
                "docgen never deletes files, so remove them by hand):",
              leftovers
            );
          }
          if (drifted.length === 0 && leftovers.length === 0) {
            console.log(pc.green(`Docs are up to date (checked ${writes.length} file(s)).`));
          }
          return;
        }

        for (const write of writes) {
          await mkdir(path.dirname(write.filePath), { recursive: true });
          await writeFile(write.filePath, write.content, "utf8");
          console.log(pc.green(`Wrote ${write.filePath}`));
        }
      } catch (err) {
        fail((err as Error).message);
      }
    });

  return program;
}

const isMainModule = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  createProgram().parse();
}
