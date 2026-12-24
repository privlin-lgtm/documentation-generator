import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileExists, readOptional } from "../src/core/fs-utils.js";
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
      await expect(readOptional(dir)).rejects.toThrow();
    });
  });
});

describe("fileExists", () => {
  it("is true only for a file, and false when a parent folder is missing or became a file", async () => {
    await withTempDir({ "a.txt": "hello" }, async (dir) => {
      expect(await fileExists(path.join(dir, "a.txt"))).toBe(true);
      expect(await fileExists(dir)).toBe(false);
      expect(await fileExists(path.join(dir, "gone/a.txt"))).toBe(false);
      expect(await fileExists(path.join(dir, "a.txt/b.txt"))).toBe(false);
    });
  });
});
