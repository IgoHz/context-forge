import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v4";
import type {
  ExecutionMemoryState,
  ExecutionStateRepository,
} from "../application/ports.js";

const stateSchema = z
  .object({
    executionId: z.string().min(1),
    taskFingerprint: z.string().min(1),
    selectedMemoryIds: z.array(z.string()),
    memoryVersion: z.string().min(1),
    estimatedTokens: z.number().int().nonnegative(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export class JsonExecutionStateRepository implements ExecutionStateRepository {
  constructor(private readonly stateDirectory: string) {}

  async read(executionId: string): Promise<ExecutionMemoryState | undefined> {
    const filePath = this.filePath(executionId);
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const result = stateSchema.safeParse(parsed);
      if (!result.success || result.data.executionId !== executionId) {
        await rm(filePath, { force: true });
        return undefined;
      }
      return result.data;
    } catch (error) {
      if (isFileMissing(error)) return undefined;
      if (error instanceof SyntaxError) {
        await rm(filePath, { force: true });
        return undefined;
      }
      throw error;
    }
  }

  async write(state: ExecutionMemoryState): Promise<void> {
    const validated = stateSchema.parse(state);
    await mkdir(this.stateDirectory, { recursive: true });
    const destination = this.filePath(validated.executionId);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(validated, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporary, destination);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async delete(executionId: string): Promise<void> {
    await rm(this.filePath(executionId), { force: true });
  }

  private filePath(executionId: string): string {
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(executionId)) {
      throw new Error(
        "executionId may contain only letters, numbers, dots, underscores, and hyphens",
      );
    }
    const root = path.resolve(this.stateDirectory);
    const filePath = path.resolve(root, `${executionId}.json`);
    const relativePath = path.relative(root, filePath);
    if (
      relativePath === "" ||
      relativePath === ".." ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)
    )
      throw new Error("Invalid execution ID path");
    return filePath;
  }
}

function isFileMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
