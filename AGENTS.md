# AGENTS.md

doc-generator (`docgen`) is a Node.js CLI that scans a project's Python, JavaScript and
TypeScript source and generates a `README.md` and per-module API docs from static analysis,
with an optional Claude rewrite of the README (`--llm`).

## Commands and healthy output

Node 20.19+ for development (the CLI itself runs on Node 18+). Python 3 on `PATH` for the
Python parser tests.

| Command | Healthy output |
|---|---|
| `npm ci` | ends with `found 0 vulnerabilities` |
| `npm run lint` | `> eslint .` and nothing else |
| `npm run typecheck` | `> tsc --noEmit` and nothing else |
| `npm run format:check` | `All matched files use Prettier code style!` |
| `npm test` | `Test Files  N passed (N)` and `Tests  M passed (M)`, nothing failed or skipped |
| `npm run build` | `Build success`, and `dist/cli.js`, `dist/index.js`, `dist/ast_dump.py` exist |
| `npm audit` | `found 0 vulnerabilities` |
| `npm audit --omit=dev --audit-level=high` | `found 0 vulnerabilities` (this one runs in CI) |

CI runs the steps in `.github/workflows/ci.yml` on every push and PR.

## Layout and boundaries

- `src/cli.ts`: the `docgen generate` command. Flags, the README overwrite guard, `--check`,
  and all file writes. Only this file writes to disk.
- `src/core/`: project scanning (`project-scanner.ts`, `scanner.ts`), manifest reading
  (`project-metadata.ts`), the generated-README marker (`generated-marker.ts`) and file
  helpers (`fs-utils.ts`).
- `src/parsers/`: one parser per language behind the `LanguageParser` interface in
  `src/types.ts`, registered in `registry.ts`. The Python parser shells out to
  `ast_dump.py` next to it (stdlib only).
- `src/generators/`: pure functions that turn a `ProjectStructure` into Markdown. No I/O.
- `src/enhancers/`: the optional Claude rewrite. The only code that calls the Anthropic API.
  The runtime model is `DEFAULT_MODEL` in `claude-enhancer.ts`; change it only with its own test.
- `src/index.ts`: the public library exports. Changing an export is a breaking change.
- `test/`: vitest. Shared fixtures and fake Anthropic clients live in `test/helpers.ts`.
- `scripts/copy-assets.mjs`: copies the Python helper into `dist/` after the build.

## Rules

- Tests first: write the failing test, run it and see it fail, then fix.
- Fix the code, not the test. Never skip, disable or weaken a test to get green.
- Validate at the edges (CLI flags, files read from disk, API replies) and never swallow
  exceptions. Expected cases, such as a missing optional file, are handled explicitly;
  anything else is thrown or reported.
- No real API calls in tests. Inject a fake client or stub `fetch`.
- Never read `.env` files or commit secrets.
- Never read `ANTHROPIC_API_KEY`. Tests use the fakes in `test/helpers.ts`; only `--llm`
  reads the key, at runtime.
- One branch per change, PR into `master`. Never push to `master` directly.
- Merge commits only, never squash or rebase.
- Never merge your own PR.

## Known pitfalls

- npm 10.9.x crashes with an `edgesOut` error when it resolves vitest 4's peers. To add,
  remove or upgrade a dependency, use `npx npm@11 install ...`. `npm ci` on npm 10 is fine.
- Stay on vitest 4. vitest 5 needs Node `^22.12.0 || ^24.0.0 || >=26.0.0`, and CI runs
  Node 20.
- Tests that spawn Python need room for a cold interpreter start; vitest's 5 s default timed
  out on CI. Give them the same 30 s timeout as the local `PYTHON_TEST_TIMEOUT_MS` in
  `test/python-parser.test.ts` and `test/cli.test.ts`.
- `"npm install"` is a substring of `"pnpm install"`. When asserting on install commands,
  match the whole line or the whole code block, not the bare command.
