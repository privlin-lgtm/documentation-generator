import { readFile } from "node:fs/promises";

/** Reads a UTF-8 file, or returns null if it doesn't exist. Any other error (e.g. permissions) is thrown. */
export async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
