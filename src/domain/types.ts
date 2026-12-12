import { z } from "zod/v4";

export const memoryTypes = [
  "architecture",
  "convention",
  "decision",
  "workflow",
  "experience",
  "reference",
] as const;

export const scopes = ["global", "project", "module"] as const;

export const priorities = ["critical", "high", "normal", "low"] as const;

export const workflowStages = ["plan", "build", "review", "fix"] as const;

const stringList = z.array(z.string().trim().min(1));

export const memoryMetadataSchema = z
  .object({
    id: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9-]*$/,
        "Use lowercase letters, digits, and hyphens",
      ),
    title: z
      .string()
      .trim()
      .min(1)
      .refine((value) => !/[\r\n]/.test(value), "Title must be a single line"),
    type: z.enum(memoryTypes),
    scope: z.array(z.enum(scopes)).min(1),
    domains: stringList.default([]),
    applies_to: stringList.default([]).refine(
      (patterns) =>
        patterns.every((pattern) => {
          const segments = pattern.replaceAll("\\", "/").split("/");
          return (
            !pattern.startsWith("/") &&
            !/^[A-Za-z]:/.test(pattern) &&
            !segments.includes("..")
          );
        }),
      "Path patterns must be repository-relative and cannot traverse upward",
    ),
    triggers: stringList.default([]),
    excludes: stringList.default([]),
    priority: z.enum(priorities).default("normal"),
    dependencies: stringList.default([]),
    workflow_stages: z.array(z.enum(workflowStages)).default([]),
    description: z.string().trim().optional(),
  })
  .strict();

export const taskDescriptorSchema = z
  .object({
    intent: z.enum(["implement", "refactor", "debug", "review", "analyze"]),
    domains: stringList.default([]),
    keywords: stringList.default([]),
    affectedPaths: stringList.default([]).refine(
      (paths) =>
        paths.every((value) => {
          const segments = value.replaceAll("\\", "/").split("/");
          return (
            !value.startsWith("/") &&
            !/^[A-Za-z]:/.test(value) &&
            !segments.includes("..")
          );
        }),
      "Affected paths must be repository-relative and cannot traverse upward",
    ),
    workflowStage: z.enum(workflowStages).optional(),
    description: z.string().optional(),
    projectId: z.string().trim().min(1).optional(),
  })
  .strict();

export const scoringWeightsSchema = z
  .object({
    scope: z.number().finite().nonnegative(),
    domain: z.number().finite().nonnegative(),
    path: z.number().finite().nonnegative(),
    trigger: z.number().finite().nonnegative(),
    priority: z.number().finite().nonnegative(),
    workflowStage: z.number().finite().nonnegative(),
  })
  .strict()
  .refine((weights) => Object.values(weights).some((weight) => weight > 0), {
    message: "At least one scoring weight must be greater than zero",
  });

export type MemoryMetadata = Readonly<z.infer<typeof memoryMetadataSchema>>;
export type TaskDescriptor = Readonly<z.infer<typeof taskDescriptorSchema>>;
export type MemoryType = (typeof memoryTypes)[number];
export type MemoryPriority = (typeof priorities)[number];
export type WorkflowStage = (typeof workflowStages)[number];
export type MemoryScoringWeights = Readonly<
  z.infer<typeof scoringWeightsSchema>
>;

export interface CatalogNote {
  readonly metadata: MemoryMetadata;
  readonly path: string;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
  readonly changedAt: string;
}

export interface CatalogIndexes {
  readonly byId: ReadonlyMap<string, CatalogNote>;
  readonly byDomain: ReadonlyMap<string, readonly string[]>;
  readonly byType: ReadonlyMap<MemoryType, readonly string[]>;
  readonly byTrigger: ReadonlyMap<string, readonly string[]>;
  readonly byPath: ReadonlyMap<string, readonly string[]>;
}

export interface InvalidCatalogNote {
  readonly path: string;
  readonly errors: readonly string[];
}

export interface CatalogSnapshot {
  readonly notes: readonly CatalogNote[];
  readonly indexes: CatalogIndexes;
  readonly invalidNotes: readonly InvalidCatalogNote[];
  readonly duplicateIds: readonly string[];
  readonly brokenDependencies: readonly {
    readonly noteId: string;
    readonly dependencyId: string;
  }[];
  readonly catalogVersion: string;
  readonly discoveredCount: number;
  readonly updatedCount: number;
  readonly deletedCount: number;
  readonly cacheHit: boolean;
}

export interface MemoryDocument {
  readonly id: string;
  readonly metadata: MemoryMetadata;
  readonly body: string;
}

export interface ScoreContribution {
  readonly scope: number;
  readonly domain: number;
  readonly path: number;
  readonly trigger: number;
  readonly priority: number;
  readonly workflowStage: number;
}

export interface ScoredMemory {
  readonly note: CatalogNote;
  readonly score: number;
  readonly contributions: ScoreContribution;
  readonly reasons: readonly string[];
}

export interface MemorySelection {
  readonly selected: readonly ScoredMemory[];
  readonly excluded: readonly {
    readonly id: string;
    readonly reason: string;
  }[];
}

export interface ContextExclusion {
  readonly id: string;
  readonly reason: string;
  readonly estimatedTokens: number;
}

export interface ContextAssemblyResult {
  readonly content: string;
  readonly selectedNoteIds: readonly string[];
  readonly includedNoteIds: readonly string[];
  readonly excludedNotes: readonly ContextExclusion[];
  readonly totalEstimatedTokens: number;
  readonly remainingTokens: number;
}
