import { describe, expect, it } from "vitest";
import {
  MemoryService,
  optionallyRerank,
} from "../src/application/memory-service.js";
import type {
  ExecutionMemoryState,
  ExecutionStateRepository,
  MemoryRepository,
  TaskFingerprinter,
} from "../src/application/ports.js";
import { ApproximateTokenEstimator } from "../src/infrastructure/approximate-token-estimator.js";
import type {
  CatalogSnapshot,
  MemoryDocument,
  TaskDescriptor,
} from "../src/domain/types.js";
import { catalogIndexes, catalogNote, task } from "./helpers.js";

const taskFingerprinter: TaskFingerprinter = {
  fingerprint(input: TaskDescriptor): string {
    return JSON.stringify({
      ...input,
      domains: [...input.domains].sort(),
      keywords: [...input.keywords].sort(),
      affectedPaths: [...input.affectedPaths].sort(),
    });
  },
};

class MemoryRepositoryFake implements MemoryRepository {
  snapshot: CatalogSnapshot;
  readonly documents = new Map<string, MemoryDocument>();

  constructor(notes: CatalogSnapshot["notes"]) {
    this.snapshot = {
      notes,
      indexes: catalogIndexes(notes),
      invalidNotes: [],
      duplicateIds: [],
      brokenDependencies: [],
      catalogVersion: "catalog-v1",
      discoveredCount: notes.length,
      updatedCount: notes.length,
      deletedCount: 0,
      cacheHit: false,
    };
    for (const note of notes) {
      this.documents.set(note.metadata.id, {
        id: note.metadata.id,
        metadata: note.metadata,
        body: `Complete body for ${note.metadata.id}.\n`,
      });
    }
  }

  async refresh(): Promise<CatalogSnapshot> {
    return this.snapshot;
  }

  async readNote(id: string): Promise<MemoryDocument> {
    const document = this.documents.get(id);
    if (document === undefined) throw new Error(`Unknown ID ${id}`);
    return document;
  }
}

class StateRepositoryFake implements ExecutionStateRepository {
  readonly states = new Map<string, ExecutionMemoryState>();

  async read(executionId: string): Promise<ExecutionMemoryState | undefined> {
    return this.states.get(executionId);
  }

  async write(state: ExecutionMemoryState): Promise<void> {
    this.states.set(state.executionId, state);
  }

  async delete(executionId: string): Promise<void> {
    this.states.delete(executionId);
  }
}

function fixture() {
  const base = catalogNote({ id: "base", domains: ["backend"] });
  const actions = catalogNote({
    id: "actions",
    domains: ["backend"],
    dependencies: ["base"],
    applies_to: ["src/**/api/*.ts"],
  });
  const unrelated = catalogNote({ id: "styling", domains: ["styling"] });
  const repository = new MemoryRepositoryFake([actions, base, unrelated]);
  const states = new StateRepositoryFake();
  const service = new MemoryService(
    repository,
    new ApproximateTokenEstimator(),
    states,
    { projectId: "repo-1" },
    taskFingerprinter,
  );
  return { repository, states, service };
}

describe("memory application service", () => {
  it("filters catalog metadata and reports candidate scores and dependency closure", async () => {
    const { service } = fixture();
    const catalog = await service.catalog({ domains: ["backend"] });
    expect(catalog.notes.map((note) => note.metadata.id)).toEqual([
      "actions",
      "base",
    ]);

    const selection = await service.select(task, { tokenBudget: 500 });
    expect(selection.selected.map((item) => item.id)).toEqual(["actions"]);
    expect(selection.resolvedDependencyIds).toEqual(["base", "actions"]);
    expect(selection.selected[0]?.contributions.path).toBe(0.25);
    expect(selection.diagnostics.discoveredNotes).toBe(3);
    expect(await service.catalog({ types: ["decision"] })).toMatchObject({
      notes: [],
    });
    expect(
      await service.catalog({ query: "actions", types: ["convention"] }),
    ).toMatchObject({
      notes: [{ metadata: { id: "actions" } }],
    });
    expect(await service.catalog({ domains: ["missing"] })).toMatchObject({
      notes: [],
    });
    expect(await service.catalog({ includeInvalid: true })).toMatchObject({
      invalidNotes: [],
    });
    const overBudget = await service.select(task, { tokenBudget: 1 });
    expect(overBudget.selected).toEqual([]);
    expect(
      overBudget.excluded.find((item) => item.id === "actions")?.reason,
    ).toContain("token budget");
    const differentProject = await service.select({
      ...task,
      projectId: "another-repository",
    });
    expect(differentProject.selected).toEqual([]);
  });

  it("loads complete notes and excludes the whole dependent selection when budget is insufficient", async () => {
    const { service } = fixture();
    const loaded = await service.load(["actions"], { tokenBudget: 500 });
    expect(loaded.includedNoteIds).toEqual(["base", "actions"]);
    expect(loaded.content).toContain("Complete body for actions.");

    const excluded = await service.load(["actions"], { tokenBudget: 20 });
    expect(excluded.includedNoteIds).toEqual([]);
    expect(excluded.excludedNotes[0]?.id).toBe("actions");
  });

  it("persists and reuses a selection only while task and catalog versions match", async () => {
    const { service, repository, states } = fixture();
    const first = await service.prepare({
      task,
      tokenBudget: 500,
      executionId: "run-1",
    });
    expect(first.reusedPreviousSelection).toBe(false);
    expect(states.states.get("run-1")?.selectedMemoryIds).toEqual(["actions"]);

    const reused = await service.prepare({
      task,
      tokenBudget: 500,
      executionId: "run-1",
    });
    expect(reused.reusedPreviousSelection).toBe(true);

    const changedDescriptor = await service.prepare({
      task: { ...task, domains: ["validation", "other"] },
      tokenBudget: 500,
      executionId: "run-1",
    });
    expect(changedDescriptor.reusedPreviousSelection).toBe(false);

    repository.snapshot = {
      ...repository.snapshot,
      catalogVersion: "catalog-v2",
    };
    const refreshed = await service.prepare({
      task,
      tokenBudget: 500,
      executionId: "run-1",
    });
    expect(refreshed.reusedPreviousSelection).toBe(false);
    await service.invalidateExecution("run-1");
    expect(states.states.has("run-1")).toBe(false);
  });

  it("invalidates execution reuse when task scope changes", async () => {
    const { service } = fixture();
    await service.prepare({ task, tokenBudget: 500, executionId: "run-2" });
    const changed = await service.prepare({
      task: { ...task, affectedPaths: ["src/styles/theme.css"] },
      tokenBudget: 500,
      executionId: "run-2",
    });
    expect(changed.reusedPreviousSelection).toBe(false);
  });

  it("does not reuse IDs when the token budget changes and supports stateless preparation", async () => {
    const { service, states } = fixture();
    await service.prepare({ task, tokenBudget: 500, executionId: "run-3" });
    const tooSmall = await service.prepare({
      task,
      tokenBudget: 1,
      executionId: "run-3",
    });
    expect(tooSmall.reusedPreviousSelection).toBe(false);
    expect(tooSmall.context.selectedNoteIds).toEqual([]);

    const statesBeforeStatelessCall = states.states.size;
    const stateless = await service.prepare({
      task,
      tokenBudget: 500,
      reusePreviousSelection: false,
    });
    expect(stateless.context.includedNoteIds).toContain("actions");
    expect(states.states.size).toBe(statesBeforeStatelessCall);
  });

  it("reuses equivalent task descriptors whose unordered arrays differ only in order", async () => {
    const { service } = fixture();
    await service.prepare({
      task: { ...task, domains: ["validation", "backend"] },
      tokenBudget: 500,
      executionId: "run-sorted",
    });
    const reordered = await service.prepare({
      task: { ...task, domains: ["backend", "validation"] },
      tokenBudget: 500,
      executionId: "run-sorted",
    });
    expect(reordered.reusedPreviousSelection).toBe(true);
    expect(
      await service.prepare({
        task,
        tokenBudget: 500,
        includeMetadata: true,
      }),
    ).toMatchObject({
      context: { content: expect.stringContaining("memory-note:") },
    });
  });

  it("reports reranker fallback and propagates note-load failures", async () => {
    const { repository, states } = fixture();
    const service = new MemoryService(
      repository,
      new ApproximateTokenEstimator(),
      states,
      { projectId: "repo-1" },
      taskFingerprinter,
      {
        rerank() {
          return Promise.reject("unavailable");
        },
      },
    );
    const reranked = await service.select({
      ...task,
      domains: ["backend"],
    });
    expect(reranked.rerankerFallback).toContain(
      "Reranking failed; deterministic ordering retained",
    );
    repository.documents.delete("actions");
    await expect(
      service.load(["actions"], { tokenBudget: 500 }),
    ).rejects.toThrow(/Unknown ID/);
  });

  it("rejects a selected note when a required dependency is explicitly excluded", async () => {
    const parent = catalogNote({
      id: "parent",
      domains: ["validation"],
      applies_to: ["src/**/api/**"],
      dependencies: ["excluded-dependency"],
    });
    const excludedDependency = catalogNote({
      id: "excluded-dependency",
      domains: ["unrelated"],
      excludes: ["server action"],
    });
    const service = new MemoryService(
      new MemoryRepositoryFake([parent, excludedDependency]),
      new ApproximateTokenEstimator(),
      new StateRepositoryFake(),
      {},
      taskFingerprinter,
    );
    await expect(service.select(task)).rejects.toThrow(
      /Required dependency "excluded-dependency" is incompatible with the task/,
    );
  });

  it("falls back after reranker failures and ignores IDs the reranker invents", async () => {
    const a = catalogNote({ id: "a" });
    const b = catalogNote({ id: "b" });
    const candidates = [
      {
        note: a,
        score: 0.7,
        contributions: {
          scope: 1,
          domain: 1,
          path: 0,
          trigger: 0,
          priority: 0.5,
          workflowStage: 0,
        },
        reasons: [],
      },
      {
        note: b,
        score: 0.6,
        contributions: {
          scope: 1,
          domain: 1,
          path: 0,
          trigger: 0,
          priority: 0.5,
          workflowStage: 0,
        },
        reasons: [],
      },
    ];
    const ordered = await optionallyRerank(candidates, task, {
      async rerank() {
        return ["b", "b", "invented"];
      },
    });
    expect(ordered.selected.map((item) => item.note.metadata.id)).toEqual([
      "b",
      "a",
    ]);
    const fallback = await optionallyRerank(candidates, task, {
      async rerank() {
        throw new Error("offline");
      },
    });
    expect(fallback.selected).toEqual(candidates);
    expect(fallback.error).toContain("deterministic ordering retained");
    const nonErrorFallback = await optionallyRerank(candidates, task, {
      rerank() {
        return Promise.reject("offline");
      },
    });
    expect(nonErrorFallback.error).toBe(
      "Reranking failed; deterministic ordering retained",
    );
    expect(
      await optionallyRerank(candidates.slice(0, 1), task, {
        async rerank() {
          throw new Error("should not run for one candidate");
        },
      }),
    ).toMatchObject({ selected: [candidates[0]] });
  });
});
