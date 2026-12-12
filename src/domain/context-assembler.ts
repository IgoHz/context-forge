import type { ContextAssemblyResult, MemoryDocument } from "./types.js";

export interface TokenEstimator {
  estimate(text: string): number;
}

export interface ContextAssemblyOptions {
  readonly tokenBudget: number;
  readonly reserveTokens?: number;
  readonly includeMetadata?: boolean;
  readonly selectedNoteIds: readonly string[];
}

function renderDocument(
  document: MemoryDocument,
  includeMetadata: boolean,
): string {
  const serializedMetadata = JSON.stringify(document.metadata).replaceAll(
    "--",
    "-\\u002d",
  );
  const header = includeMetadata
    ? `<!-- memory-note: ${serializedMetadata} -->\n# ${document.metadata.title}\n\n`
    : `# ${document.metadata.title}\n\n`;
  return `${header}${document.body}`;
}

function estimateTokens(estimator: TokenEstimator, text: string): number {
  const tokens = estimator.estimate(text);
  if (!Number.isSafeInteger(tokens) || tokens < 0) {
    throw new RangeError(
      "Token estimator must return a non-negative safe integer",
    );
  }
  return tokens;
}

export function assembleContext(
  orderedIds: readonly string[],
  documents: ReadonlyMap<string, MemoryDocument>,
  estimator: TokenEstimator,
  options: ContextAssemblyOptions,
): ContextAssemblyResult {
  if (!Number.isInteger(options.tokenBudget) || options.tokenBudget < 1) {
    throw new RangeError("tokenBudget must be a positive integer");
  }
  const reserveTokens = options.reserveTokens ?? 0;
  if (
    !Number.isInteger(reserveTokens) ||
    reserveTokens < 0 ||
    reserveTokens >= options.tokenBudget
  ) {
    throw new RangeError(
      "reserveTokens must be non-negative and smaller than tokenBudget",
    );
  }

  const dependencyMap = new Map(
    [...documents.entries()].map(([id, document]) => [
      id,
      document.metadata.dependencies,
    ]),
  );
  const contentSections: string[] = [];
  const tokenCosts = new Map<string, number>();
  const excludedNotes: {
    id: string;
    reason: string;
    estimatedTokens: number;
  }[] = [];
  const budget = options.tokenBudget - reserveTokens;
  let totalEstimatedTokens = 0;
  const includedNoteIds: string[] = [];

  const selectedNoteIds = options.selectedNoteIds;
  const groups: string[][] = [];
  const resolutionOrder = new Map(
    orderedIds.map((id, index) => [id, index] as const),
  );
  for (const id of selectedNoteIds) {
    const group: string[] = [];
    const visited = new Set<string>();
    function collect(dependencyId: string): void {
      if (visited.has(dependencyId)) return;
      visited.add(dependencyId);
      const dependencies = [...(dependencyMap.get(dependencyId) ?? [])].sort(
        (left, right) =>
          (resolutionOrder.get(left) ?? Number.MAX_SAFE_INTEGER) -
          (resolutionOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
      );
      for (const nestedDependency of dependencies) {
        collect(nestedDependency);
      }
      group.push(dependencyId);
    }
    collect(id);
    if (group.length > 0) groups.push(group);
  }

  const included = new Set<string>();
  for (const group of groups) {
    const newIds = group.filter((id) => !included.has(id));
    const renderedGroup = new Map<string, string>();
    let groupCost = 0;
    let missingId: string | undefined;
    for (const id of newIds) {
      const document = documents.get(id);
      if (document === undefined) {
        missingId = id;
        break;
      }
      const rendered = renderDocument(
        document,
        options.includeMetadata ?? false,
      );
      const cost = estimateTokens(estimator, rendered);
      renderedGroup.set(id, rendered);
      tokenCosts.set(id, cost);
      groupCost += cost;
    }
    const rootId = group[group.length - 1];
    if (rootId === undefined) {
      throw new Error("Cannot assemble an empty memory selection group");
    }
    if (missingId !== undefined) {
      excludedNotes.push({
        id: rootId,
        reason: `Required note "${missingId}" could not be loaded`,
        estimatedTokens: 0,
      });
      continue;
    }
    if (totalEstimatedTokens + groupCost > budget) {
      const rootCost = tokenCosts.get(rootId) ?? 0;
      excludedNotes.push({
        id: rootId,
        reason:
          "Complete note and required dependencies exceed remaining budget",
        estimatedTokens: rootCost,
      });
      continue;
    }
    for (const id of newIds) {
      included.add(id);
      includedNoteIds.push(id);
      const rendered = renderedGroup.get(id);
      if (rendered === undefined) {
        throw new Error(
          `Complete rendered content for memory note "${id}" is missing`,
        );
      }
      contentSections.push(rendered);
    }
    totalEstimatedTokens += groupCost;
  }

  return {
    content: contentSections.join("\n\n"),
    selectedNoteIds: options.selectedNoteIds,
    includedNoteIds,
    excludedNotes,
    totalEstimatedTokens,
    remainingTokens: budget - totalEstimatedTokens,
  };
}
