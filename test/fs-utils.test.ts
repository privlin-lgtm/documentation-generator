import path from "node:path";
import { describe, expect, it } from "vitest";
import { readOptional } from "../src/core/fs-utils.js";
import { withTempDir } from "./helpers.js";

describe("readOptional", () => {
  it("returns the file's text, or null when the file doesn't exist", async () => {
    await withTempDir({ "a.txt": "hello" }, async (dir) => {
      expect(await readOptional(path.join(dir, "a.txt"))).toBe("hello");
      expect(await readOptional(path.join(dir, "missing.txt"))).toBeNull();
    });
  });

  it("throws other read errors instead of swallowing them", async () => {
    await withTempDir({}, async (dir) => {
      // Reading a directory fails with EISDIR, not ENOENT.
      await expect(readOptional(dir)).rejects.toThrow();
    });
  });
});
