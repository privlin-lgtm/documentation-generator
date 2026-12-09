import fg from "fast-glob";
import ignore from "ignore";
import path from "node:path";
import { readOptional } from "./fs-utils.js";

const DEFAULT_IGNORES = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/__pycache__/**",
  "**/*.min.js",
  "**/venv/**",
  "**/.venv/**",
];

/** Finds files matching `patterns` under `rootDir`, respecting the project's .gitignore. */
export async function findSourceFiles(rootDir: string, patterns: string[]): Promise<string[]> {
  const ig = ignore();
  const gitignore = await readOptional(path.join(rootDir, ".gitignore"));
  if (gitignore !== null) ig.add(gitignore);

  const matches = await fg(patterns, {
    cwd: rootDir,
    ignore: DEFAULT_IGNORES,
    absolute: false,
    dot: false,
  });

  return matches
    .filter((relPath) => !ig.ignores(relPath))
    .map((relPath) => path.join(rootDir, relPath))
    .sort();
}
