import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryService } from "../src/application/memory-service.js";
import { taskDescriptorSchema } from "../src/domain/types.js";
import { ApproximateTokenEstimator } from "../src/infrastructure/approximate-token-estimator.js";
import { MarkdownMemoryRepository } from "../src/infrastructure/filesystem/markdown-memory-repository.js";
import { JsonExecutionStateRepository } from "../src/infrastructure/json-execution-state-repository.js";
import { Sha256TaskFingerprinter } from "../src/infrastructure/sha256-task-fingerprinter.js";
import { markdownNote } from "./helpers.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("end-to-end task memory preparation", () => {
  it("retrieves only relevant complete notes and required dependencies across task types", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "context-forge-e2e-"));
    temporaryDirectories.push(root);
    const memoryDirectory = path.join(root, "memory");
    const fixtures = [
      {
        directory: "conventions",
        filename: "validation.md",
        metadata: {
          id: "validation-conventions",
          title: "Validation Conventions",
          type: "convention",
          domains: ["backend", "validation"],
          applies_to: ["src/**/api/**"],
          triggers: ["zod"],
          priority: "high",
        },
        body: "Always validate untrusted server-action input with the shared schema.\n",
      },
      {
        directory: "architecture",
        filename: "actions.md",
        metadata: {
          id: "server-actions",
          title: "Server Action Architecture",
          type: "architecture",
          domains: ["backend", "server-actions"],
          applies_to: ["src/**/api/**"],
          triggers: ["server action"],
          dependencies: ["validation-conventions"],
          workflow_stages: ["build"],
        },
        body: "Keep server actions at a feature boundary and return the shared result shape.\n",
      },
      {
        directory: "architecture",
        filename: "fsd.md",
        metadata: {
          id: "fsd-architecture",
          title: "Feature-Sliced Design",
          type: "architecture",
          domains: ["frontend", "architecture"],
          applies_to: ["src/features/**/ui/**"],
          triggers: ["fsd"],
          workflow_stages: ["build"],
        },
        body: "Keep feature UI inside its slice and import only through public APIs.\n",
      },
      {
        directory: "conventions",
        filename: "styling.md",
        metadata: {
          id: "styling-system",
          title: "Styling System",
          type: "convention",
          domains: ["styling"],
          applies_to: ["src/**/styles/**/*.css"],
          triggers: ["design tokens"],
          workflow_stages: ["build"],
        },
        body: "Use shared design tokens and avoid one-off global selectors.\n",
      },
      {
        directory: "workflows",
        filename: "review.md",
        metadata: {
          id: "typescript-review",
          title: "TypeScript Review",
          type: "workflow",
          domains: ["typescript", "review"],
          triggers: ["typescript review"],
          workflow_stages: ["review"],
        },
        body: "Review type boundaries, error paths, and focused regression tests.\n",
      },
      {
        directory: "experiences",
        filename: "debugging.md",
        metadata: {
          id: "debugging-regressions",
          title: "Debugging Regressions",
          type: "experience",
          domains: ["debugging"],
          triggers: ["intermittent failure"],
          workflow_stages: ["fix"],
        },
        body: "Reproduce first, isolate the failing transition, then add a regression test.\n",
      },
    ];
    for (const fixture of fixtures) {
      const directory = path.join(memoryDirectory, fixture.directory);
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, fixture.filename),
        markdownNote(fixture.metadata, fixture.body),
      );
    }

    const memory = new MemoryService(
      new MarkdownMemoryRepository({ memoryDirectory }),
      new ApproximateTokenEstimator(),
      new JsonExecutionStateRepository(path.join(root, "state")),
      { defaultTokenBudget: 2000 },
      new Sha256TaskFingerprinter(),
    );
    const cases = [
      {
        task: {
          intent: "implement",
          domains: ["backend", "validation"],
          keywords: ["server action", "zod"],
          affectedPaths: ["src/features/orders/api/action.ts"],
          workflowStage: "build",
        },
        expected: ["server-actions", "validation-conventions"],
        unrelated: ["fsd-architecture", "styling-system"],
      },
      {
        task: {
          intent: "refactor",
          domains: ["frontend", "architecture"],
          keywords: ["FSD"],
          affectedPaths: ["src/features/cart/ui/cart.tsx"],
          workflowStage: "build",
        },
        expected: ["fsd-architecture"],
        unrelated: ["server-actions", "styling-system"],
      },
      {
        task: {
          intent: "implement",
          domains: ["styling"],
          keywords: ["design tokens"],
          affectedPaths: ["src/shared/styles/theme.css"],
          workflowStage: "build",
        },
        expected: ["styling-system"],
        unrelated: ["server-actions", "fsd-architecture"],
      },
      {
        task: {
          intent: "review",
          domains: ["typescript", "review"],
          keywords: ["TypeScript review"],
          affectedPaths: ["src/shared/api/result.ts"],
          workflowStage: "review",
        },
        expected: ["typescript-review"],
        unrelated: ["styling-system", "debugging-regressions"],
      },
      {
        task: {
          intent: "debug",
          domains: ["debugging"],
          keywords: ["intermittent failure"],
          affectedPaths: ["src/features/cart/api/load.ts"],
          workflowStage: "fix",
        },
        expected: ["debugging-regressions"],
        unrelated: ["typescript-review", "styling-system"],
      },
    ] as const;

    for (const scenario of cases) {
      const prepared = await memory.prepare({
        task: taskDescriptorSchema.parse(scenario.task),
        tokenBudget: 2000,
      });
      expect(prepared.context.includedNoteIds).toEqual(
        expect.arrayContaining(scenario.expected),
      );
      for (const id of scenario.unrelated) {
        expect(prepared.context.includedNoteIds).not.toContain(id);
      }
      for (const id of scenario.expected) {
        const fixture = fixtures.find((item) => item.metadata["id"] === id);
        if (fixture === undefined)
          throw new Error(`Missing e2e fixture "${id}"`);
        expect(prepared.context.content).toContain(fixture.body);
      }
      expect(prepared.context.totalEstimatedTokens).toBeLessThanOrEqual(2000);
      expect(prepared.context.remainingTokens).toBeGreaterThanOrEqual(0);
      if (scenario.expected.length === 2) {
        expect(
          prepared.context.includedNoteIds.indexOf("validation-conventions"),
        ).toBeLessThan(
          prepared.context.includedNoteIds.indexOf("server-actions"),
        );
      }
    }
  });
});
