import {
  DependencyResolutionError,
  resolveDependencies,
} from "../domain/dependencies.js";
import {
  assembleContext,
  type TokenEstimator,
} from "../domain/context-assembler.js";
import {
  type CatalogNote,
  type CatalogSnapshot,
  type CatalogIndexes,
  type MemoryType,
  type MemoryDocument,
  type MemoryScoringWeights,
  type ScoredMemory,
  type TaskDescriptor,
} from "../domain/types.js";
import { selectMemories, defaultScoringWeights } from "../domain/selector.js";
import type {
  ExecutionMemoryState,
  ExecutionStateRepository,
  MemoryRepository,
  MemoryReranker,
  TaskFingerprinter,
} from "./ports.js";

export interface MemoryServiceConfig {
  readonly defaultTokenBudget: number;
  readonly minimumScore: number;
  readonly maxNotes: number;
  readonly scoringWeights: MemoryScoringWeights;
  readonly reserveTokens: number;
  readonly projectId?: string;
}

export interface SelectionResult {
  readonly selected: readonly {
    readonly id: string;
    readonly title: string;
    readonly score: number;
    readonly contributions: ScoredMemory["contributions"];
    readonly reasons: readonly string[];
    readonly dependencies: readonly string[];
    readonly estimatedTokens: number;
  }[];
  readonly excluded: readonly {
    readonly id: string;
    readonly reason: string;
  }[];
  readonly resolvedDependencyIds: readonly string[];
  readonly estimatedTokens: number;
  readonly rerankerFallback?: string;
  readonly diagnostics: {
    readonly discoveredNotes: number;
    readonly candidateCount: number;
    readonly selectedCount: number;
    readonly excludedCount: number;
    readonly catalogVersion: string;
    readonly cacheHit: boolean;
  };
}

export interface PrepareContextOptions {
  readonly task: TaskDescriptor;
  readonly tokenBudget: number;
  readonly executionId?: string;
  readonly reusePreviousSelection?: boolean;
  readonly includeMetadata?: boolean;
}

function estimatedTokens(note: CatalogNote): number {
  return Math.ceil(note.sizeBytes / 4) + 10;
}

function catalogNoteById(snapshot: CatalogSnapshot): Map<string, CatalogNote> {
  return new Map(snapshot.indexes.byId);
}

function filterIndex<K extends string>(
  index: ReadonlyMap<K, readonly string[]>,
  allowedIds: ReadonlySet<string>,
): ReadonlyMap<K, readonly string[]> {
  const filtered = new Map<K, readonly string[]>();
  for (const [key, ids] of index) {
    const matches = ids.filter((id) => allowedIds.has(id));
    if (matches.length > 0) filtered.set(key, matches);
  }
  return filtered;
}

function filteredIndexes(
  indexes: CatalogIndexes,
  notes: readonly CatalogNote[],
): CatalogIndexes {
  const allowedIds = new Set(notes.map((note) => note.metadata.id));
  return {
    byId: new Map(notes.map((note) => [note.metadata.id, note])),
    byDomain: filterIndex(indexes.byDomain, allowedIds),
    byType: filterIndex(indexes.byType, allowedIds),
    byTrigger: filterIndex(indexes.byTrigger, allowedIds),
    byPath: filterIndex(indexes.byPath, allowedIds),
  };
}

function rejectIncompatibleDependencies(
  roots: readonly string[],
  notes: readonly CatalogNote[],
  exclusions: readonly { readonly id: string; readonly reason: string }[],
): void {
  const notesById = new Map(notes.map((note) => [note.metadata.id, note]));
  const exclusionsById = new Map(
    exclusions.map((item) => [item.id, item.reason]),
  );
  const visited = new Set<string>();
  const incompatibleReasons = [
    "Task matches exclusion",
    "Scope does not match",
    "Workflow stage does not match",
  ];
  function visit(id: string): void {
    if (visited.has(id)) return;
    visited.add(id);
    const note = notesById.get(id);
    if (note === undefined) return;
    for (const dependencyId of note.metadata.dependencies) {
      const reason = exclusionsById.get(dependencyId);
      if (
        reason !== undefined &&
        incompatibleReasons.some((prefix) => reason.startsWith(prefix))
      ) {
        throw new DependencyResolutionError(
          `Required dependency "${dependencyId}" is incompatible with the task: ${reason}`,
          [id, dependencyId],
        );
      }
      visit(dependencyId);
    }
  }
  roots.forEach(visit);
}

export class MemoryService {
  private readonly config: MemoryServiceConfig;

  constructor(
    private readonly memoryRepository: MemoryRepository,
    private readonly tokenEstimator: TokenEstimator,
    private readonly stateRepository: ExecutionStateRepository,
    config: Partial<MemoryServiceConfig> = {},
    private readonly taskFingerprinter: TaskFingerprinter,
    private readonly reranker?: MemoryReranker,
  ) {
    this.config = {
      defaultTokenBudget: config.defaultTokenBudget ?? 4000,
      minimumScore: config.minimumScore ?? 0.25,
      maxNotes: config.maxNotes ?? 20,
      scoringWeights: config.scoringWeights ?? defaultScoringWeights,
      reserveTokens: config.reserveTokens ?? 0,
      ...(config.projectId === undefined
        ? {}
        : { projectId: config.projectId }),
    };
  }

  async catalog(
    filters: {
      readonly domains?: readonly string[];
      readonly types?: readonly MemoryType[];
      readonly query?: string;
      readonly includeInvalid?: boolean;
    } = {},
  ): Promise<CatalogSnapshot> {
    const snapshot = await this.memoryRepository.refresh();
    const query = filters.query?.toLocaleLowerCase();
    let candidates: readonly CatalogNote[] = snapshot.notes;
    if (filters.domains !== undefined) {
      const domainIds = new Set(
        filters.domains.flatMap(
          (domain) =>
            snapshot.indexes.byDomain.get(domain.toLocaleLowerCase()) ?? [],
        ),
      );
      candidates = candidates.filter((note) => domainIds.has(note.metadata.id));
    }
    if (filters.types !== undefined) {
      const typeIds = new Set(
        filters.types.flatMap(
          (type) => snapshot.indexes.byType.get(type) ?? [],
        ),
      );
      candidates = candidates.filter((note) => typeIds.has(note.metadata.id));
    }
    const notes = candidates.filter((note) => {
      if (query !== undefined) {
        const searchable = [
          note.metadata.id,
          note.metadata.title,
          note.metadata.description ?? "",
          ...note.metadata.domains,
          ...note.metadata.triggers,
        ]
          .join(" ")
          .toLocaleLowerCase();
        if (!searchable.includes(query)) return false;
      }
      return true;
    });
    return {
      ...snapshot,
      notes,
      indexes: filteredIndexes(snapshot.indexes, notes),
      invalidNotes: filters.includeInvalid ? snapshot.invalidNotes : [],
    };
  }

  async select(
    task: TaskDescriptor,
    options: {
      readonly tokenBudget?: number;
      readonly minimumScore?: number;
      readonly maxNotes?: number;
    } = {},
  ): Promise<SelectionResult> {
    const snapshot = await this.memoryRepository.refresh();
    return this.selectFromSnapshot(snapshot, task, options);
  }

  private async selectFromSnapshot(
    snapshot: CatalogSnapshot,
    task: TaskDescriptor,
    options: {
      readonly tokenBudget?: number;
      readonly minimumScore?: number;
      readonly maxNotes?: number;
    },
  ): Promise<SelectionResult> {
    const effectiveTask =
      this.config.projectId !== undefined && task.projectId === undefined
        ? { ...task, projectId: this.config.projectId }
        : task;
    const rankedSelection = selectMemories(snapshot.notes, effectiveTask, {
      weights: this.config.scoringWeights,
      minimumScore: options.minimumScore ?? this.config.minimumScore,
      maxNotes: options.maxNotes ?? this.config.maxNotes,
      ...(this.config.projectId === undefined
        ? {}
        : { projectId: this.config.projectId }),
    });
    const reranked = await optionallyRerank(
      rankedSelection.selected,
      effectiveTask,
      this.reranker,
    );
    const selection = { ...rankedSelection, selected: reranked.selected };
    const rootIds = selection.selected.map((item) => item.note.metadata.id);
    rejectIncompatibleDependencies(rootIds, snapshot.notes, selection.excluded);
    const notesById = catalogNoteById(snapshot);
    const resolvedDependencyIds = resolveDependencies(rootIds, snapshot.notes);
    const tokenBudget = options.tokenBudget ?? this.config.defaultTokenBudget;
    if (!Number.isSafeInteger(tokenBudget) || tokenBudget < 1) {
      throw new RangeError("tokenBudget must be a positive safe integer");
    }
    let remaining = tokenBudget - this.config.reserveTokens;
    if (remaining < 0)
      throw new RangeError("Token budget must exceed the configured reserve");
    const selected = selection.selected.map((item) => ({
      id: item.note.metadata.id,
      title: item.note.metadata.title,
      score: item.score,
      contributions: item.contributions,
      reasons: item.reasons,
      dependencies: item.note.metadata.dependencies,
      estimatedTokens: estimatedTokens(item.note),
    }));
    const excluded = [...selection.excluded];
    const allowedIds = new Set<string>();
    for (const item of selected) {
      const closure = resolveDependencies([item.id], snapshot.notes);
      const cost = closure.reduce((sum, id) => {
        const note = notesById.get(id);
        return (
          sum +
          (note === undefined || allowedIds.has(id) ? 0 : estimatedTokens(note))
        );
      }, 0);
      if (cost > remaining) {
        excluded.push({
          id: item.id,
          reason: "Selection and required dependencies exceed token budget",
        });
        continue;
      }
      remaining -= cost;
      closure.forEach((id) => allowedIds.add(id));
    }
    const budgetedSelected = selected.filter((item) => allowedIds.has(item.id));
    const budgetedDependencyIds = resolvedDependencyIds.filter((id) =>
      allowedIds.has(id),
    );
    const estimatedTokenCount =
      tokenBudget - this.config.reserveTokens - remaining;
    const selectedCount = budgetedSelected.length;
    return {
      selected: budgetedSelected,
      excluded,
      resolvedDependencyIds: budgetedDependencyIds,
      estimatedTokens: estimatedTokenCount,
      diagnostics: {
        discoveredNotes: snapshot.discoveredCount,
        candidateCount: snapshot.notes.length,
        selectedCount,
        excludedCount: excluded.length,
        catalogVersion: snapshot.catalogVersion,
        cacheHit: snapshot.cacheHit,
      },
      ...(reranked.error === undefined
        ? {}
        : { rerankerFallback: reranked.error }),
    };
  }

  async load(
    noteIds: readonly string[],
    options: {
      readonly tokenBudget?: number;
      readonly includeMetadata?: boolean;
    },
  ): Promise<ReturnType<typeof assembleContext>> {
    const snapshot = await this.memoryRepository.refresh();
    const orderedIds = resolveDependencies(noteIds, snapshot.notes);
    const documents = await this.readDocuments(orderedIds);
    const tokenBudget = options.tokenBudget ?? this.config.defaultTokenBudget;
    return assembleContext(orderedIds, documents, this.tokenEstimator, {
      tokenBudget,
      reserveTokens: this.config.reserveTokens,
      ...(options.includeMetadata === undefined
        ? {}
        : { includeMetadata: options.includeMetadata }),
      selectedNoteIds: noteIds,
    });
  }

  async prepare(options: PrepareContextOptions): Promise<{
    readonly selection: SelectionResult;
    readonly context: ReturnType<typeof assembleContext>;
    readonly reusedPreviousSelection: boolean;
    readonly diagnostics: {
      readonly durationMs: number;
      readonly selectionReused: boolean;
      readonly catalogVersion: string;
    };
  }> {
    if (!Number.isSafeInteger(options.tokenBudget) || options.tokenBudget < 1) {
      throw new RangeError("tokenBudget must be a positive safe integer");
    }
    const startedAt = performance.now();
    const snapshot = await this.memoryRepository.refresh();
    const taskKey = this.taskFingerprinter.fingerprint(options.task);
    const previous =
      options.executionId !== undefined &&
      options.reusePreviousSelection !== false
        ? await this.stateRepository.read(options.executionId)
        : undefined;
    const previousMatchesTask =
      previous !== undefined &&
      previous.taskFingerprint === taskKey &&
      previous.memoryVersion === snapshot.catalogVersion &&
      previous.selectedMemoryIds.every((id) =>
        snapshot.notes.some((note) => note.metadata.id === id),
      );
    const freshSelection = await this.selectFromSnapshot(
      snapshot,
      options.task,
      {
        tokenBudget: options.tokenBudget,
      },
    );
    const freshIds = freshSelection.selected.map((item) => item.id);
    const canReuse =
      previousMatchesTask &&
      previous !== undefined &&
      previous.selectedMemoryIds.length === freshIds.length &&
      previous.selectedMemoryIds.every((id, index) => id === freshIds[index]);
    const selectedIds =
      canReuse && previous !== undefined
        ? previous.selectedMemoryIds
        : freshIds;
    const selection = freshSelection;
    const orderedIds = resolveDependencies(selectedIds, snapshot.notes);
    const documents = await this.readDocuments(orderedIds);
    const context = assembleContext(
      orderedIds,
      documents,
      this.tokenEstimator,
      {
        tokenBudget: options.tokenBudget,
        reserveTokens: this.config.reserveTokens,
        ...(options.includeMetadata === undefined
          ? {}
          : { includeMetadata: options.includeMetadata }),
        selectedNoteIds: selectedIds,
      },
    );
    if (options.executionId !== undefined) {
      const state: ExecutionMemoryState = {
        executionId: options.executionId,
        taskFingerprint: taskKey,
        selectedMemoryIds: selectedIds.filter((id) =>
          context.includedNoteIds.includes(id),
        ),
        memoryVersion: snapshot.catalogVersion,
        estimatedTokens: context.totalEstimatedTokens,
        updatedAt: new Date().toISOString(),
      };
      await this.stateRepository.write(state);
    }
    return {
      selection,
      context,
      reusedPreviousSelection: canReuse,
      diagnostics: {
        durationMs: Math.max(0, performance.now() - startedAt),
        selectionReused: canReuse,
        catalogVersion: snapshot.catalogVersion,
      },
    };
  }

  async refresh(force = false): Promise<CatalogSnapshot> {
    return this.memoryRepository.refresh(force);
  }

  async invalidateExecution(executionId: string): Promise<void> {
    await this.stateRepository.delete(executionId);
  }

  private async readDocuments(
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, MemoryDocument>> {
    const documents = new Map<string, MemoryDocument>();
    for (const id of ids)
      documents.set(id, await this.memoryRepository.readNote(id));
    return documents;
  }
}

export async function optionallyRerank(
  selection: readonly ScoredMemory[],
  task: TaskDescriptor,
  reranker: MemoryReranker | undefined,
): Promise<{
  readonly selected: readonly ScoredMemory[];
  readonly error?: string;
}> {
  if (reranker === undefined || selection.length < 2)
    return { selected: selection };
  try {
    const ids = await reranker.rerank({
      task,
      candidates: selection.map(({ note }) => note),
    });
    const byId = new Map(
      selection.map((candidate) => [candidate.note.metadata.id, candidate]),
    );
    const seen = new Set<string>();
    const reranked: ScoredMemory[] = [];
    for (const id of ids) {
      const candidate = byId.get(id);
      if (candidate !== undefined && !seen.has(id)) {
        seen.add(id);
        reranked.push(candidate);
      }
    }
    for (const candidate of selection) {
      if (!seen.has(candidate.note.metadata.id)) reranked.push(candidate);
    }
    return { selected: reranked };
  } catch (error) {
    return {
      selected: selection,
      error:
        error instanceof Error
          ? `Reranking failed; deterministic ordering retained: ${error.message}`
          : "Reranking failed; deterministic ordering retained",
    };
  }
}
