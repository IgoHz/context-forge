import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { readdir, lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import {
  memoryMetadataSchema,
  type CatalogIndexes,
  type CatalogNote,
  type CatalogSnapshot,
  type InvalidCatalogNote,
  type MemoryType,
  type MemoryDocument,
  type MemoryMetadata,
} from "../../domain/types.js";
import { globMatches } from "../../domain/selector.js";
import type { MemoryRepository } from "../../application/ports.js";

const FRONTMATTER_DELIMITER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const DEFAULT_FRONTMATTER_LIMIT = 32 * 1024;

interface CachedMetadata {
  readonly stamp: string;
  readonly metadata?: MemoryMetadata;
  readonly error?: string;
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

function isWithinRoot(root: string, target: string): boolean {
  const relativePath = path.relative(root, target);
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}

function isIgnored(relativePath: string, patterns: readonly string[]): boolean {
  const segments = relativePath.split("/");
  return patterns.some(
    (pattern) =>
      globMatches(pattern, relativePath) ||
      segments.some((segment) => globMatches(pattern, segment)),
  );
}

function formatYamlErrors(
  errors: readonly { message: string; linePos?: readonly { line: number }[] }[],
): string[] {
  return errors.map((error) => {
    const line = error.linePos?.[0]?.line;
    return line === undefined
      ? error.message
      : `line ${line}: ${error.message}`;
  });
}

function parseMetadata(frontmatter: string): MemoryMetadata {
  const document = parseDocument(frontmatter, {
    uniqueKeys: true,
    prettyErrors: false,
  });
  if (document.errors.length > 0) {
    throw new Error(formatYamlErrors(document.errors).join("; "));
  }
  const parsed = document.toJS({ maxAliasCount: 0 });
  const result = memoryMetadataSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      result.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; "),
    );
  }
  return result.data;
}

function addToIndex<K extends string>(
  index: Map<K, string[]>,
  key: K,
  id: string,
): void {
  const ids = index.get(key) ?? [];
  ids.push(id);
  index.set(key, ids);
}

function buildIndexes(notes: readonly CatalogNote[]): CatalogIndexes {
  const byId = new Map<string, CatalogNote>();
  const byDomain = new Map<string, string[]>();
  const byType = new Map<MemoryType, string[]>();
  const byTrigger = new Map<string, string[]>();
  const byPath = new Map<string, string[]>();
  for (const note of notes) {
    byId.set(note.metadata.id, note);
    addToIndex(byType, note.metadata.type, note.metadata.id);
    for (const domain of note.metadata.domains) {
      addToIndex(byDomain, domain.toLocaleLowerCase(), note.metadata.id);
    }
    for (const trigger of note.metadata.triggers) {
      addToIndex(byTrigger, trigger.toLocaleLowerCase(), note.metadata.id);
    }
    for (const pattern of note.metadata.applies_to) {
      addToIndex(byPath, pattern, note.metadata.id);
    }
  }
  return { byId, byDomain, byType, byTrigger, byPath };
}

export class MarkdownMemoryRepository implements MemoryRepository {
  private readonly root: string;
  private readonly ignoredPatterns: readonly string[];
  private readonly maxNoteSizeBytes: number;
  private readonly maxFrontmatterBytes: number;
  private readonly metadataCache = new Map<string, CachedMetadata>();
  private currentSnapshot: CatalogSnapshot | undefined;
  private notesById = new Map<string, CatalogNote>();

  constructor(options: {
    readonly memoryDirectory: string;
    readonly ignoredPatterns?: readonly string[];
    readonly maxNoteSizeBytes?: number;
    readonly maxFrontmatterBytes?: number;
  }) {
    this.root = path.resolve(options.memoryDirectory);
    this.ignoredPatterns = options.ignoredPatterns ?? [
      ".git",
      "node_modules",
      ".context-forge",
      "**/.DS_Store",
    ];
    this.maxNoteSizeBytes = options.maxNoteSizeBytes ?? 512 * 1024;
    this.maxFrontmatterBytes =
      options.maxFrontmatterBytes ?? DEFAULT_FRONTMATTER_LIMIT;
  }

  async refresh(force = false): Promise<CatalogSnapshot> {
    const rootRealPath = await realpath(this.root);
    const discoveredPaths: string[] = [];
    await this.discover(rootRealPath, rootRealPath, discoveredPaths);
    discoveredPaths.sort();
    const nextCache = new Map<string, CachedMetadata>();
    const notes: CatalogNote[] = [];
    const invalidNotes: InvalidCatalogNote[] = [];
    let unchanged = this.currentSnapshot !== undefined && !force;
    let updatedCount = 0;

    for (const absolutePath of discoveredPaths) {
      const relativePath = toPosix(path.relative(rootRealPath, absolutePath));
      const stats = await lstat(absolutePath);
      const stamp = `${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
      const previous = force ? undefined : this.metadataCache.get(relativePath);
      let cached = previous?.stamp === stamp ? previous : undefined;
      if (cached === undefined) {
        unchanged = false;
        updatedCount++;
        try {
          if (stats.size > this.maxNoteSizeBytes) {
            throw new Error(
              `File exceeds maximum size of ${this.maxNoteSizeBytes} bytes`,
            );
          }
          const prefix = await this.readPrefix(
            absolutePath,
            Math.min(stats.size, this.maxFrontmatterBytes),
          );
          const match = FRONTMATTER_DELIMITER.exec(prefix);
          if (match === null) {
            throw new Error(
              stats.size > this.maxFrontmatterBytes
                ? `Frontmatter is missing or exceeds ${this.maxFrontmatterBytes} bytes`
                : "Expected YAML frontmatter between --- delimiters",
            );
          }
          cached = { stamp, metadata: parseMetadata(match[1] ?? "") };
        } catch (error) {
          cached = {
            stamp,
            error:
              error instanceof Error
                ? error.message
                : "Unable to parse metadata",
          };
        }
      }
      nextCache.set(relativePath, cached);
      if (cached.metadata === undefined) {
        invalidNotes.push({
          path: relativePath,
          errors: [cached.error ?? "Metadata is invalid"],
        });
        continue;
      }
      notes.push({
        metadata: cached.metadata,
        path: relativePath,
        sizeBytes: stats.size,
        modifiedAt: stats.mtime.toISOString(),
        changedAt: stats.ctime.toISOString(),
      });
    }

    const discoveredRelativePaths = new Set(
      discoveredPaths.map((filePath) =>
        toPosix(path.relative(rootRealPath, filePath)),
      ),
    );
    const deletedCount = [...this.metadataCache.keys()].filter(
      (relativePath) => !discoveredRelativePaths.has(relativePath),
    ).length;
    if (deletedCount > 0 || nextCache.size !== this.metadataCache.size) {
      unchanged = false;
    }
    const idsToPaths = new Map<string, string[]>();
    for (const note of notes) {
      const paths = idsToPaths.get(note.metadata.id) ?? [];
      paths.push(note.path);
      idsToPaths.set(note.metadata.id, paths);
    }
    const duplicateIds = [...idsToPaths.entries()]
      .filter(([, paths]) => paths.length > 1)
      .map(([id]) => id)
      .sort();
    const duplicateSet = new Set(duplicateIds);
    const uniqueNotes = notes.filter(
      (note) => !duplicateSet.has(note.metadata.id),
    );
    for (const id of duplicateIds) {
      for (const note of notes.filter((item) => item.metadata.id === id)) {
        invalidNotes.push({
          path: note.path,
          errors: [`Duplicate note identifier "${id}"`],
        });
      }
    }
    const uniqueIds = new Set(uniqueNotes.map((note) => note.metadata.id));
    const brokenDependencies = uniqueNotes.flatMap((note) =>
      note.metadata.dependencies
        .filter((dependencyId) => !uniqueIds.has(dependencyId))
        .map((dependencyId) => ({ noteId: note.metadata.id, dependencyId })),
    );
    const versionInput = uniqueNotes
      .map(
        (note) =>
          `${note.path}\0${note.metadata.id}\0${note.sizeBytes}\0${note.modifiedAt}\0${note.changedAt}`,
      )
      .sort()
      .join("\n");
    const snapshot: CatalogSnapshot = {
      notes: uniqueNotes,
      indexes: buildIndexes(uniqueNotes),
      invalidNotes: invalidNotes.sort((left, right) =>
        left.path.localeCompare(right.path),
      ),
      duplicateIds,
      brokenDependencies,
      catalogVersion: createHash("sha256").update(versionInput).digest("hex"),
      discoveredCount: discoveredPaths.length,
      updatedCount,
      deletedCount,
      cacheHit: unchanged,
    };
    this.metadataCache.clear();
    for (const [relativePath, cached] of nextCache)
      this.metadataCache.set(relativePath, cached);
    this.currentSnapshot = snapshot;
    this.notesById = new Map(
      uniqueNotes.map((note) => [note.metadata.id, note]),
    );
    return snapshot;
  }

  async readNote(id: string): Promise<MemoryDocument> {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
      throw new Error("Invalid memory note ID");
    if (this.currentSnapshot === undefined) await this.refresh();
    const catalogNote = this.notesById.get(id);
    if (catalogNote === undefined)
      throw new Error(`Memory note "${id}" was not found or is invalid`);

    const rootRealPath = await realpath(this.root);
    const absolutePath = path.resolve(rootRealPath, catalogNote.path);
    if (!isWithinRoot(rootRealPath, absolutePath)) {
      throw new Error(
        "Resolved memory note path escapes the configured memory directory",
      );
    }
    const linkStats = await lstat(absolutePath);
    if (linkStats.isSymbolicLink() || !linkStats.isFile()) {
      throw new Error(
        "Memory note is not a regular file; symbolic links are not followed",
      );
    }
    const resolvedPath = await realpath(absolutePath);
    if (!isWithinRoot(rootRealPath, resolvedPath)) {
      throw new Error(
        "Memory note resolves outside the configured memory directory",
      );
    }
    const file = await open(
      resolvedPath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let source: string;
    try {
      const stats = await file.stat();
      if (!stats.isFile()) throw new Error("Memory note is not a regular file");
      if (stats.size > this.maxNoteSizeBytes) {
        throw new Error(
          `Memory note exceeds maximum size of ${this.maxNoteSizeBytes} bytes`,
        );
      }
      if (
        stats.size !== catalogNote.sizeBytes ||
        stats.mtime.toISOString() !== catalogNote.modifiedAt ||
        stats.ctime.toISOString() !== catalogNote.changedAt
      ) {
        await this.refresh(true);
        throw new Error(
          `Memory note "${id}" changed after catalog selection; select it again`,
        );
      }
      const readSource = await file.readFile("utf8");
      const finalStats = await file.stat();
      if (
        finalStats.size !== stats.size ||
        finalStats.mtimeMs !== stats.mtimeMs ||
        finalStats.ctimeMs !== stats.ctimeMs
      ) {
        await this.refresh(true);
        throw new Error(
          `Memory note "${id}" changed while it was being loaded; select it again`,
        );
      }
      source = readSource;
    } finally {
      await file.close();
    }
    const match = FRONTMATTER_DELIMITER.exec(source);
    if (match === null)
      throw new Error(`Memory note "${id}" has invalid YAML frontmatter`);
    const metadata = parseMetadata(match[1] ?? "");
    if (metadata.id !== id) {
      await this.refresh(true);
      throw new Error(
        `Memory note "${id}" changed identity; refresh and select it again`,
      );
    }
    return {
      id,
      metadata,
      body: source.slice(match[0].length),
    };
  }

  private async discover(
    directory: string,
    rootRealPath: string,
    output: string[],
  ): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolutePath = path.join(directory, entry.name);
      const relativePath = toPosix(path.relative(rootRealPath, absolutePath));
      if (isIgnored(relativePath, this.ignoredPatterns)) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await this.discover(absolutePath, rootRealPath, output);
      } else if (entry.name.toLocaleLowerCase().endsWith(".md")) {
        const stats = await lstat(absolutePath);
        if (stats.isFile() && !stats.isSymbolicLink())
          output.push(absolutePath);
      }
    }
  }

  private async readPrefix(filePath: string, length: number): Promise<string> {
    const file = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, 0);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  }
}
