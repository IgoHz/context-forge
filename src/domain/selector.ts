import {
  type CatalogNote,
  type MemoryScoringWeights,
  type MemorySelection,
  type ScoreContribution,
  type ScoredMemory,
  type TaskDescriptor,
  scoringWeightsSchema,
} from "./types.js";

export const defaultScoringWeights: MemoryScoringWeights = {
  scope: 0.2,
  domain: 0.2,
  path: 0.25,
  trigger: 0.2,
  priority: 0.1,
  workflowStage: 0.05,
};

const priorityValue = {
  critical: 1,
  high: 0.75,
  normal: 0.5,
  low: 0.25,
} as const;

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function globMatches(pattern: string, value: string): boolean {
  const normalized = pattern.replaceAll("\\", "/");
  let expression = "^";
  for (let index = 0; index < normalized.length; index++) {
    const character = normalized[index];
    if (character === "*" && normalized[index + 1] === "*") {
      if (normalized[index + 2] === "/") {
        expression += "(?:.*/)?";
        index += 2;
      } else {
        expression += ".*";
        index++;
      }
    } else if (character === "*") {
      expression += "[^/]*";
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += character?.replace(/[.+^${}()|[\]\\]/g, "\\$&") ?? "";
    }
  }
  return new RegExp(`${expression}$`).test(value.replaceAll("\\", "/"));
}

function pathMatches(note: CatalogNote, task: TaskDescriptor): boolean {
  return note.metadata.applies_to.some((pattern) =>
    task.affectedPaths.some((path) => globMatches(pattern, path)),
  );
}

function isExcluded(
  note: CatalogNote,
  task: TaskDescriptor,
): string | undefined {
  const taskText = normalize(
    [
      task.description ?? "",
      ...task.domains,
      ...task.keywords,
      ...task.affectedPaths,
    ].join(" "),
  );
  const matchingExclusion = note.metadata.excludes.find((value) =>
    taskText.includes(normalize(value)),
  );
  return matchingExclusion === undefined
    ? undefined
    : `Task matches exclusion "${matchingExclusion}"`;
}

function scopeCompatible(
  note: CatalogNote,
  task: TaskDescriptor,
  configuredProjectId?: string,
): boolean {
  const { scope } = note.metadata;
  if (scope.includes("global")) return true;
  if (scope.includes("project")) {
    return (
      configuredProjectId === undefined ||
      task.projectId === undefined ||
      task.projectId === configuredProjectId
    );
  }
  return scope.includes("module") && pathMatches(note, task);
}

export function selectMemories(
  notes: readonly CatalogNote[],
  task: TaskDescriptor,
  options: {
    readonly weights?: MemoryScoringWeights;
    readonly minimumScore?: number;
    readonly maxNotes?: number;
    readonly projectId?: string;
  } = {},
): MemorySelection {
  const weights = scoringWeightsSchema.parse(
    options.weights ?? defaultScoringWeights,
  );
  const minimumScore = options.minimumScore ?? 0.25;
  if (!Number.isFinite(minimumScore) || minimumScore < 0 || minimumScore > 1) {
    throw new RangeError("minimumScore must be between 0 and 1");
  }
  if (
    options.maxNotes !== undefined &&
    (!Number.isInteger(options.maxNotes) || options.maxNotes < 1)
  ) {
    throw new RangeError("maxNotes must be a positive integer");
  }

  const taskDomains = new Set(task.domains.map(normalize));
  const taskText = normalize(
    [
      task.description ?? "",
      ...task.keywords,
      ...task.domains,
      task.intent,
    ].join(" "),
  );
  const totalWeight = Object.values(weights).reduce(
    (sum, weight) => sum + weight,
    0,
  );
  const scored: ScoredMemory[] = [];
  const excluded: { id: string; reason: string }[] = [];

  for (const note of notes) {
    const { metadata } = note;
    const exclusion = isExcluded(note, task);
    if (exclusion !== undefined) {
      excluded.push({ id: metadata.id, reason: exclusion });
      continue;
    }
    if (!scopeCompatible(note, task, options.projectId)) {
      excluded.push({
        id: metadata.id,
        reason: "Scope does not match the task",
      });
      continue;
    }
    if (
      metadata.workflow_stages.length > 0 &&
      (task.workflowStage === undefined ||
        !metadata.workflow_stages.includes(task.workflowStage))
    ) {
      excluded.push({
        id: metadata.id,
        reason: "Workflow stage does not match the task",
      });
      continue;
    }

    const domain = metadata.domains.some((domainName) =>
      taskDomains.has(normalize(domainName)),
    );
    const path = pathMatches(note, task);
    const trigger = metadata.triggers.some((value) =>
      taskText.includes(normalize(value)),
    );
    if (!domain && !path && !trigger) {
      excluded.push({
        id: metadata.id,
        reason: "No matching domain, repository path, or trigger",
      });
      continue;
    }

    const signals: ScoreContribution = {
      scope: metadata.scope.includes("global") ? 0.8 : 1,
      domain: domain ? 1 : 0,
      path: path ? 1 : 0,
      trigger: trigger ? 1 : 0,
      priority: priorityValue[metadata.priority],
      workflowStage:
        metadata.workflow_stages.length === 0
          ? 0
          : task.workflowStage !== undefined &&
              metadata.workflow_stages.includes(task.workflowStage)
            ? 1
            : 0,
    };
    const contributions: ScoreContribution = {
      scope: (weights.scope * signals.scope) / totalWeight,
      domain: (weights.domain * signals.domain) / totalWeight,
      path: (weights.path * signals.path) / totalWeight,
      trigger: (weights.trigger * signals.trigger) / totalWeight,
      priority: (weights.priority * signals.priority) / totalWeight,
      workflowStage:
        (weights.workflowStage * signals.workflowStage) / totalWeight,
    };
    const score = Object.values(contributions).reduce(
      (sum, contribution) => sum + contribution,
      0,
    );
    if (score < minimumScore) {
      excluded.push({
        id: metadata.id,
        reason: `Score ${score.toFixed(3)} is below threshold`,
      });
      continue;
    }

    const reasons = [
      ...(domain ? ["Matching domain"] : []),
      ...(path ? ["Matching repository path"] : []),
      ...(trigger ? ["Matching trigger"] : []),
      ...(metadata.priority === "critical"
        ? ["Critical priority increased the score"]
        : []),
    ];
    scored.push({ note, score, contributions, reasons });
  }

  scored.sort(
    (left, right) =>
      right.score - left.score ||
      left.note.metadata.id.localeCompare(right.note.metadata.id),
  );
  const selected =
    options.maxNotes === undefined ? scored : scored.slice(0, options.maxNotes);
  for (const skipped of scored.slice(selected.length)) {
    excluded.push({
      id: skipped.note.metadata.id,
      reason: "Maximum note count reached",
    });
  }

  return { selected, excluded };
}
