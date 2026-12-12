import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownMemoryRepository } from "../src/infrastructure/filesystem/markdown-memory-repository.js";
import { JsonExecutionStateRepository } from "../src/infrastructure/json-execution-state-repository.js";
import { Sha256TaskFingerprinter } from "../src/infrastructure/sha256-task-fingerprinter.js";
import { taskDescriptorSchema } from "../src/domain/types.js";
import { markdownNote } from "./helpers.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "context-forge-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("filesystem memory repository", () => {
  it("discovers recursive notes, caches metadata, preserves whole bodies, and invalidates changes", async () => {
    const root = await temporaryDirectory();
    const nested = path.join(root, "conventions");
    await mkdir(nested);
    const notePath = path.join(nested, "validation.md");
    await writeFile(
      notePath,
      markdownNote(
        { id: "validation", domains: ["backend"] },
        "# Keep all\n\nOriginal  body.\n",
      ),
    );
    const repository = new MarkdownMemoryRepository({ memoryDirectory: root });

    const first = await repository.refresh();
    expect(first.notes.map((note) => note.metadata.id)).toEqual(["validation"]);
    expect(first.updatedCount).toBe(1);
    expect(first.indexes.byDomain.get("backend")).toEqual(["validation"]);
    expect(first.indexes.byType.get("convention")).toEqual(["validation"]);
    expect(first.indexes.byId.get("validation")?.path).toBe(
      "conventions/validation.md",
    );
    expect(first.cacheHit).toBe(false);
    const cached = await repository.refresh();
    expect(cached.cacheHit).toBe(true);
    expect(cached.updatedCount).toBe(0);
    expect((await repository.readNote("validation")).body).toBe(
      "# Keep all\n\nOriginal  body.\n",
    );

    await writeFile(
      notePath,
      markdownNote(
        { id: "validation", domains: ["backend"] },
        "Changed body.\n",
      ),
    );
    const changed = await repository.refresh();
    expect(changed.cacheHit).toBe(false);
    expect(changed.updatedCount).toBe(1);
    await rm(notePath);
    const deleted = await repository.refresh();
    expect(deleted.notes).toEqual([]);
    expect(deleted.deletedCount).toBe(1);
  });

  it("reports malformed metadata, duplicate IDs, and missing dependencies", async () => {
    const root = await temporaryDirectory();
    await writeFile(
      path.join(root, "one.md"),
      markdownNote({ id: "duplicate", dependencies: ["absent"] }),
    );
    await writeFile(
      path.join(root, "two.md"),
      markdownNote({ id: "duplicate" }),
    );
    await writeFile(
      path.join(root, "invalid.md"),
      "---\nid: bad\n---\nNo title.\n",
    );
    const catalog = await new MarkdownMemoryRepository({
      memoryDirectory: root,
    }).refresh();
    expect(catalog.duplicateIds).toEqual(["duplicate"]);
    expect(catalog.notes).toHaveLength(0);
    expect(catalog.invalidNotes).toHaveLength(3);
    expect(catalog.brokenDependencies).toEqual([]);
  });

  it("skips symlinks, ignores configured paths, and prevents ID-based traversal", async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    const ignored = path.join(root, "ignored");
    await mkdir(ignored);
    await writeFile(
      path.join(ignored, "hidden.md"),
      markdownNote({ id: "hidden" }),
    );
    await symlink(
      path.join(outside, "escape.md"),
      path.join(root, "escape.md"),
    );
    await writeFile(
      path.join(outside, "escape.md"),
      markdownNote({ id: "outside" }),
    );
    const repository = new MarkdownMemoryRepository({
      memoryDirectory: root,
      ignoredPatterns: ["ignored"],
    });
    expect((await repository.refresh()).notes).toEqual([]);
    await expect(repository.readNote("../outside")).rejects.toThrow(
      /Invalid memory note ID/,
    );
  });

  it("rejects unsafe repository-relative globs and oversized notes", async () => {
    const root = await temporaryDirectory();
    await writeFile(
      path.join(root, "unsafe.md"),
      markdownNote({ id: "unsafe", applies_to: ["../src/**"] }),
    );
    await writeFile(
      path.join(root, "large.md"),
      markdownNote({ id: "large" }, "x".repeat(200)),
    );
    const repository = new MarkdownMemoryRepository({
      memoryDirectory: root,
      maxNoteSizeBytes: 180,
    });
    const result = await repository.refresh();
    expect(result.invalidNotes.map((note) => note.path)).toEqual([
      "large.md",
      "unsafe.md",
    ]);
  });

  it("reports broken dependencies when their target is absent", async () => {
    const root = await temporaryDirectory();
    await writeFile(
      path.join(root, "parent.md"),
      markdownNote({ id: "parent", dependencies: ["missing"] }),
    );
    const catalog = await new MarkdownMemoryRepository({
      memoryDirectory: root,
    }).refresh();
    expect(catalog.brokenDependencies).toEqual([
      { noteId: "parent", dependencyId: "missing" },
    ]);
  });

  it("rejects notes changed after selection and refreshes the metadata catalog", async () => {
    const root = await temporaryDirectory();
    const filePath = path.join(root, "note.md");
    await writeFile(filePath, markdownNote({ id: "note" }, "Original.\n"));
    const repository = new MarkdownMemoryRepository({ memoryDirectory: root });
    const original = await repository.refresh();
    await writeFile(
      filePath,
      markdownNote({ id: "note" }, "Modified content.\n"),
    );
    await expect(repository.readNote("note")).rejects.toThrow(
      /changed after catalog selection/,
    );
    const refreshed = await repository.refresh();
    expect(refreshed.catalogVersion).not.toBe(original.catalogVersion);
  });
});

describe("execution-state persistence", () => {
  it("writes atomically and tolerates corrupted JSON state", async () => {
    const root = await temporaryDirectory();
    const repository = new JsonExecutionStateRepository(root);
    const state = {
      executionId: "exec-1",
      taskFingerprint: "fingerprint",
      selectedMemoryIds: ["validation"],
      memoryVersion: "version",
      estimatedTokens: 10,
      updatedAt: new Date().toISOString(),
    };
    await repository.write(state);
    expect(await repository.read("exec-1")).toEqual(state);
    await writeFile(path.join(root, "broken.json"), "{bad json");
    expect(await repository.read("broken")).toBeUndefined();
    await expect(
      readFile(path.join(root, "broken.json")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      repository.write({ ...state, executionId: "../escape" }),
    ).rejects.toThrow(/executionId/);
    await repository.delete("exec-1");
    expect(await repository.read("exec-1")).toBeUndefined();
  });

  it("fingerprints semantically equivalent task descriptors deterministically", () => {
    const fingerprinter = new Sha256TaskFingerprinter();
    const first = taskDescriptorSchema.parse({
      intent: "implement",
      domains: ["backend", "validation"],
      keywords: ["zod", "actions"],
      affectedPaths: ["src/b.ts", "src/a.ts"],
      description: "Add validated actions",
    });
    const reordered = taskDescriptorSchema.parse({
      description: "Add validated actions",
      affectedPaths: ["src/a.ts", "src/b.ts"],
      keywords: ["actions", "zod"],
      domains: ["validation", "backend"],
      intent: "implement",
    });
    expect(fingerprinter.fingerprint(first)).toBe(
      fingerprinter.fingerprint(reordered),
    );
    expect(
      fingerprinter.fingerprint({
        ...first,
        description: "Different task",
      }),
    ).not.toBe(fingerprinter.fingerprint(first));
  });
});
