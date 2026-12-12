import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { MemoryService } from "../../application/memory-service.js";
import { taskDescriptorSchema, memoryTypes } from "../../domain/types.js";

const taskInput = taskDescriptorSchema;

const catalogInput = z
  .object({
    domains: z.array(z.string()).optional(),
    types: z.array(z.enum(memoryTypes)).optional(),
    query: z.string().optional(),
    includeInvalid: z.boolean().optional(),
  })
  .strict();

const selectInput = z
  .object({
    task: taskInput,
    tokenBudget: z.number().int().positive().optional(),
    minimumScore: z.number().min(0).max(1).optional(),
    maxNotes: z.number().int().positive().optional(),
    explain: z.boolean().optional(),
  })
  .strict();

const loadInput = z
  .object({
    noteIds: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/)).min(1),
    tokenBudget: z.number().int().positive().optional(),
    includeMetadata: z.boolean().optional(),
  })
  .strict();

const prepareInput = z
  .object({
    task: taskInput,
    tokenBudget: z.number().int().positive(),
    executionId: z
      .string()
      .regex(/^[a-zA-Z0-9._-]{1,128}$/)
      .optional(),
    reusePreviousSelection: z.boolean().optional(),
    explain: z.boolean().optional(),
  })
  .strict();

const refreshInput = z
  .object({
    force: z.boolean().optional(),
    validate: z.boolean().optional(),
  })
  .strict();

const errorOutput = z.object({ error: z.string() });
const scoreBreakdown = z.object({
  scope: z.number(),
  domain: z.number(),
  path: z.number(),
  trigger: z.number(),
  priority: z.number(),
  workflowStage: z.number(),
});
const selectionOutput = z.object({
  selected: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      score: z.number(),
      contributions: scoreBreakdown.optional(),
      reasons: z.array(z.string()).optional(),
      dependencies: z.array(z.string()),
      estimatedTokens: z.number().int().nonnegative(),
    }),
  ),
  excluded: z.array(z.object({ id: z.string(), reason: z.string() })),
  resolvedDependencyIds: z.array(z.string()),
  estimatedTokens: z.number().int().nonnegative(),
  rerankerFallback: z.string().optional(),
  diagnostics: z.object({
    discoveredNotes: z.number().int().nonnegative(),
    candidateCount: z.number().int().nonnegative(),
    selectedCount: z.number().int().nonnegative(),
    excludedCount: z.number().int().nonnegative(),
    catalogVersion: z.string(),
    cacheHit: z.boolean(),
  }),
});
const catalogOutput = z.union([
  z.object({
    notes: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        type: z.enum(memoryTypes),
        domains: z.array(z.string()),
        priority: z.enum(["critical", "high", "normal", "low"]),
        appliesTo: z.array(z.string()),
        dependencies: z.array(z.string()),
        estimatedTokens: z.number().int().nonnegative(),
        validationStatus: z.literal("valid"),
      }),
    ),
    invalidNotes: z.array(
      z.object({ path: z.string(), errors: z.array(z.string()) }),
    ),
    duplicateIds: z.array(z.string()),
    brokenDependencies: z.array(
      z.object({ noteId: z.string(), dependencyId: z.string() }),
    ),
    discoveredCount: z.number().int().nonnegative(),
    updatedEntries: z.number().int().nonnegative(),
    deletedEntries: z.number().int().nonnegative(),
    catalogVersion: z.string(),
    cacheHit: z.boolean(),
  }),
  errorOutput,
]);
const contextResult = z.object({
  content: z.string(),
  selectedNoteIds: z.array(z.string()),
  includedNoteIds: z.array(z.string()),
  excludedNotes: z.array(
    z.object({
      id: z.string(),
      reason: z.string(),
      estimatedTokens: z.number().int().nonnegative(),
    }),
  ),
  totalEstimatedTokens: z.number().int().nonnegative(),
  remainingTokens: z.number().int().nonnegative(),
});
const contextOutput = z.union([contextResult, errorOutput]);
const prepareOutput = z.union([
  contextResult.extend({
    selection: selectionOutput,
    reusedPreviousSelection: z.boolean(),
    diagnostics: z.object({
      durationMs: z.number().nonnegative(),
      selectionReused: z.boolean(),
      catalogVersion: z.string(),
    }),
  }),
  errorOutput,
]);
const refreshOutput = z.union([
  z.object({
    discoveredNotes: z.number().int().nonnegative(),
    validNotes: z.number().int().nonnegative(),
    updatedEntries: z.number().int().nonnegative(),
    deletedEntries: z.number().int().nonnegative(),
    invalidNotes: z.array(
      z.object({ path: z.string(), errors: z.array(z.string()) }),
    ),
    duplicateIds: z.array(z.string()),
    brokenDependencies: z.array(
      z.object({ noteId: z.string(), dependencyId: z.string() }),
    ),
    catalogVersion: z.string(),
    cacheHit: z.boolean(),
    validationRequested: z.boolean(),
    validated: z.literal(true),
  }),
  errorOutput,
]);

type ToolOutput = Readonly<Record<string, unknown>>;

function success<T extends ToolOutput>(output: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

function failure(error: unknown) {
  const message =
    error instanceof Error
      ? error.message
      : "Unexpected memory operation failure";
  const output = { error: message };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output) }],
    structuredContent: output,
    isError: true,
  };
}

export function createMemoryMcpServer(memory: MemoryService): McpServer {
  const server = new McpServer({ name: "context-forge", version: "0.1.0" });

  server.registerTool(
    "memory_catalog",
    {
      description:
        "List compact memory note metadata without loading Markdown note bodies.",
      inputSchema: catalogInput,
      outputSchema: catalogOutput,
    },
    async (input) => {
      try {
        const catalog = await memory.catalog({
          ...(input.domains === undefined ? {} : { domains: input.domains }),
          ...(input.types === undefined ? {} : { types: input.types }),
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.includeInvalid === undefined
            ? {}
            : { includeInvalid: input.includeInvalid }),
        });
        return success({
          notes: catalog.notes.map((note) => ({
            id: note.metadata.id,
            title: note.metadata.title,
            type: note.metadata.type,
            domains: note.metadata.domains,
            priority: note.metadata.priority,
            appliesTo: note.metadata.applies_to,
            dependencies: note.metadata.dependencies,
            estimatedTokens: Math.ceil(note.sizeBytes / 4),
            validationStatus: "valid",
          })),
          invalidNotes: catalog.invalidNotes,
          duplicateIds: catalog.duplicateIds,
          brokenDependencies: catalog.brokenDependencies,
          discoveredCount: catalog.discoveredCount,
          updatedEntries: catalog.updatedCount,
          deletedEntries: catalog.deletedCount,
          catalogVersion: catalog.catalogVersion,
          cacheHit: catalog.cacheHit,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "memory_select",
    {
      description:
        "Rank relevant whole memory notes for a task without returning their contents.",
      inputSchema: selectInput,
      outputSchema: z.union([selectionOutput, errorOutput]),
    },
    async (input) => {
      try {
        const selection = await memory.select(input.task, {
          ...(input.tokenBudget === undefined
            ? {}
            : { tokenBudget: input.tokenBudget }),
          ...(input.minimumScore === undefined
            ? {}
            : { minimumScore: input.minimumScore }),
          ...(input.maxNotes === undefined ? {} : { maxNotes: input.maxNotes }),
        });
        const explain = input.explain ?? true;
        return success({
          ...selection,
          selected: selection.selected.map((item) => ({
            id: item.id,
            title: item.title,
            score: item.score,
            dependencies: item.dependencies,
            estimatedTokens: item.estimatedTokens,
            ...(explain
              ? { contributions: item.contributions, reasons: item.reasons }
              : {}),
          })),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "memory_load",
    {
      description:
        "Load complete Markdown notes by stable ID; notes are never truncated.",
      inputSchema: loadInput,
      outputSchema: contextOutput,
    },
    async (input) => {
      try {
        return success({
          ...(await memory.load(input.noteIds, {
            ...(input.tokenBudget === undefined
              ? {}
              : { tokenBudget: input.tokenBudget }),
            ...(input.includeMetadata === undefined
              ? {}
              : { includeMetadata: input.includeMetadata }),
          })),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "memory_prepare_context",
    {
      description:
        "Select relevant notes, resolve dependencies, apply a token budget, and return complete context.",
      inputSchema: prepareInput,
      outputSchema: prepareOutput,
    },
    async (input) => {
      try {
        const prepared = await memory.prepare({
          task: input.task,
          tokenBudget: input.tokenBudget,
          ...(input.executionId === undefined
            ? {}
            : { executionId: input.executionId }),
          ...(input.reusePreviousSelection === undefined
            ? {}
            : { reusePreviousSelection: input.reusePreviousSelection }),
        });
        const explain = input.explain ?? true;
        return success({
          content: prepared.context.content,
          selectedNoteIds: prepared.context.selectedNoteIds,
          includedNoteIds: prepared.context.includedNoteIds,
          excludedNotes: prepared.context.excludedNotes,
          totalEstimatedTokens: prepared.context.totalEstimatedTokens,
          remainingTokens: prepared.context.remainingTokens,
          selection: {
            ...prepared.selection,
            selected: prepared.selection.selected.map((item) => ({
              id: item.id,
              title: item.title,
              score: item.score,
              dependencies: item.dependencies,
              estimatedTokens: item.estimatedTokens,
              ...(explain
                ? { contributions: item.contributions, reasons: item.reasons }
                : {}),
            })),
          },
          reusedPreviousSelection: prepared.reusedPreviousSelection,
          diagnostics: prepared.diagnostics,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "memory_refresh",
    {
      description:
        "Refresh the derived memory catalog and report validation issues.",
      inputSchema: refreshInput,
      outputSchema: refreshOutput,
    },
    async (input) => {
      try {
        const catalog = await memory.refresh(input.force);
        return success({
          discoveredNotes: catalog.discoveredCount,
          updatedEntries: catalog.updatedCount,
          deletedEntries: catalog.deletedCount,
          validNotes: catalog.notes.length,
          invalidNotes: catalog.invalidNotes,
          duplicateIds: catalog.duplicateIds,
          brokenDependencies: catalog.brokenDependencies,
          catalogVersion: catalog.catalogVersion,
          cacheHit: catalog.cacheHit,
          validationRequested: input.validate ?? true,
          validated: true,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  return server;
}
