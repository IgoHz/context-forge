import {
  memoryMetadataSchema,
  type CatalogIndexes,
  type CatalogNote,
  type MemoryType,
} from "../src/domain/types.js";

export function catalogNote(
  input: Partial<{
    id: string;
    title: string;
    type:
      | "architecture"
      | "convention"
      | "decision"
      | "workflow"
      | "experience"
      | "reference";
    scope: ("global" | "project" | "module")[];
    domains: string[];
    applies_to: string[];
    triggers: string[];
    excludes: string[];
    priority: "critical" | "high" | "normal" | "low";
    dependencies: string[];
    workflow_stages: ("plan" | "build" | "review" | "fix")[];
  }> = {},
): CatalogNote {
  const metadata = memoryMetadataSchema.parse({
    id: input.id ?? "validation",
    title: input.title ?? "Validation",
    type: input.type ?? "convention",
    scope: input.scope ?? ["project"],
    domains: input.domains ?? ["validation"],
    applies_to: input.applies_to ?? [],
    triggers: input.triggers ?? [],
    excludes: input.excludes ?? [],
    priority: input.priority ?? "normal",
    dependencies: input.dependencies ?? [],
    workflow_stages: input.workflow_stages ?? [],
  });
  return {
    metadata,
    path: `${metadata.id}.md`,
    sizeBytes: 120,
    modifiedAt: "2026-01-01T00:00:00.000Z",
    changedAt: "2026-01-01T00:00:00.000Z",
  };
}

export function catalogIndexes(notes: readonly CatalogNote[]): CatalogIndexes {
  const byDomain = new Map<string, string[]>();
  const byType = new Map<MemoryType, string[]>();
  const byTrigger = new Map<string, string[]>();
  const byPath = new Map<string, string[]>();
  const byId = new Map<string, CatalogNote>();
  for (const note of notes) {
    const id = note.metadata.id;
    byId.set(id, note);
    byType.set(note.metadata.type, [
      ...(byType.get(note.metadata.type) ?? []),
      id,
    ]);
    for (const domain of note.metadata.domains) {
      byDomain.set(domain.toLowerCase(), [
        ...(byDomain.get(domain.toLowerCase()) ?? []),
        id,
      ]);
    }
    for (const trigger of note.metadata.triggers) {
      byTrigger.set(trigger.toLowerCase(), [
        ...(byTrigger.get(trigger.toLowerCase()) ?? []),
        id,
      ]);
    }
    for (const pattern of note.metadata.applies_to) {
      byPath.set(pattern, [...(byPath.get(pattern) ?? []), id]);
    }
  }
  return { byId, byDomain, byType, byTrigger, byPath };
}

export function markdownNote(
  metadata: Record<string, unknown>,
  body = "Complete note body.\n",
): string {
  const lines = [
    "---",
    `id: ${String(metadata["id"] ?? "sample")}`,
    `title: ${String(metadata["title"] ?? "Sample note")}`,
    `type: ${String(metadata["type"] ?? "convention")}`,
    "scope:",
    "  - project",
  ];
  for (const key of [
    "domains",
    "applies_to",
    "triggers",
    "excludes",
    "dependencies",
    "workflow_stages",
  ]) {
    const values = metadata[key];
    if (Array.isArray(values)) {
      lines.push(`${key}:`);
      for (const value of values) lines.push(`  - ${String(value)}`);
    }
  }
  lines.push(
    `priority: ${String(metadata["priority"] ?? "normal")}`,
    "---",
    "",
  );
  return `${lines.join("\n")}${body}`;
}

export const task = {
  intent: "implement" as const,
  domains: ["validation"],
  keywords: ["server action"],
  affectedPaths: ["src/features/orders/api/action.ts"],
  workflowStage: "build" as const,
  description: "Implement a server action with validation",
};
