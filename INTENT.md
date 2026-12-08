# INTENT.md

## What it is and who it is for

`docgen` is a command-line tool for developers who maintain Python, JavaScript or
TypeScript projects (including mixed-language repos) and want a `README.md` and API reference
that match the code without writing them by hand.

## The problem it solves

Hand-written READMEs and API docs drift away from the code. `docgen` builds them from the
code itself (classes, functions, signatures, types and docstrings/JSDoc/TSDoc), so
regenerating them brings the docs back in line, and `--check` lets CI fail when committed
docs are stale.

## In scope

- Scanning Python (`.py`), JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`) and TypeScript
  (`.ts`, `.tsx`, `.mts`, `.cts`, skipping `.d.ts`) source, one language or all of them in one run.
- Generating `README.md` (description, install steps from the project's manifests and package
  manager, project structure, API highlights) and `docs/api/index.md` plus one Markdown file
  per module.
- Static analysis by default: offline, no API key.
- Optional `--llm` rewrite of the README by Claude, grounded in the extracted structure, with
  automatic fallback to the static draft when it fails or doesn't finish.
- `--check` to detect drift without writing.
- Never overwriting a README a person wrote, unless `--force`.
- A pluggable parser layer (`LanguageParser`) so other languages can be added.

## Out of scope

- Languages other than Python, JavaScript and TypeScript (until a parser is added).
- Docs sites, HTML output or hosting: the output is Markdown files in the repo.
- Running or importing the scanned code: analysis is static only.
- Publishing to npm: it is run from a clone with `node dist/cli.js`.

## What "done" means

- Running `docgen generate <project>` on a supported project writes an accurate `README.md`
  and API docs, or refuses clearly (exit 1) when it would replace a hand-written README.
- Running it again with no code changes produces identical files, so `--check` passes.
- A failed or incomplete `--llm` call never ends up in the README.
- All checks in `AGENTS.md` are green locally and in CI.
