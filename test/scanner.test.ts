import { mkdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findSourceFiles } from "../src/core/scanner.js";
import { withTempDir } from "./helpers.js";

describe("findSourceFiles", () => {
  it("applies .gitignore rules", async () => {
    await withTempDir({ ".gitignore": "skip.js\n", "keep.js": "", "skip.js": "" }, async (dir) => {
      expect(await findSourceFiles(dir, ["**/*.js"])).toEqual([path.join(dir, "keep.js")]);
    });
  });

  it("throws when .gitignore exists but can't be read, instead of ignoring its rules", async () => {
    await withTempDir({ "keep.js": "" }, async (dir) => {
      await mkdir(path.join(dir, ".gitignore"));
      await expect(findSourceFiles(dir, ["**/*.js"])).rejects.toThrow();
    });
  });
});
