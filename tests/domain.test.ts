import { describe, expect, it } from "vitest";
import {
  memoryMetadataSchema,
  taskDescriptorSchema,
  scoringWeightsSchema,
} from "../src/domain/types.js";
import {
  resolveDependencies,
  DependencyResolutionError,
} from "../src/domain/dependencies.js";
import { assembleContext } from "../src/domain/context-assembler.js";
import {
  defaultScoringWeights,
  globMatches,
  selectMemories,
} from "../src/domain/selector.js";
import { ApproximateTokenEstimator } from "../src/infrastructure/approximate-token-estimator.js";
import { catalogNote, task } from "./helpers.js";

describe("domain schemas", () => {
  it("validates note IDs and repository-relative paths", () => {
    const valid = {
      id: "server-actions",
      title: "Server actions",
      type: "convention",
      scope: ["project"],
      applies_to: ["src/features/**/api/*.ts"],
    };
    expect(memoryMetadataSchema.safeParse(valid).success).toBe(true);
    expect(
      memoryMetadataSchema.safeParse({ ...valid, id: "../secret" }).success,
    ).toBe(false);
    expect(
      memoryMetadataSchema.safeParse({ ...valid, title: "unsafe\nheading" })
        .success,
    ).toBe(false);
    expect(
      memoryMetadataSchema.safeParse({ ...valid, applies_to: ["../../secret"] })
        .success,
    ).toBe(false);
    expect(
      memoryMetadataSchema.safeParse({ ...valid, applies_to: ["C:/secret"] })
        .success,
    ).toBe(false);
    expect(taskDescriptorSchema.parse({ intent: "analyze" }).domains).toEqual(
      [],
    );
    expect(
      taskDescriptorSchema.safeParse({
        intent: "analyze",
        affectedPaths: ["../outside"],
      }).success,
    ).toBe(false);
    expect(
      scoringWeightsSchema.safeParse({ ...defaultScoringWeights, path: -1 })
        .success,
    ).toBe(false);
  });
});

describe("candidate selection", () => {
  it("uses domain, path, trigger, scope, exclusion, and workflow matching deterministically", () => {
    const notes = [
      catalogNote({
        id: "path-match",
        applies_to: ["src/features/**/api/*.ts"],
        priority: "normal",
      }),
      catalogNote({
        id: "trigger-match",
        domains: ["unrelated"],
        triggers: ["server action"],
      }),
      catalogNote({ id: "excluded", excludes: ["server action"] }),
      catalogNote({ id: "wrong-stage", workflow_stages: ["review"] }),
      catalogNote({
        id: "unrelated",
        domains: ["styling"],
        priority: "critical",
      }),
    ];
    const result = selectMemories(notes, task, { minimumScore: 0.25 });
    expect(result.selected.map((item) => item.note.metadata.id)).toEqual([
      "path-match",
      "trigger-match",
    ]);
    expect(result.selected[0]?.contributions.path).toBe(0.25);
    expect(
      Object.values(result.selected[0]?.contributions ?? {}).reduce(
        (sum, contribution) => sum + contribution,
        0,
      ),
    ).toBeCloseTo(result.selected[0]?.score ?? 0);
    expect(result.excluded.map((item) => item.id)).toEqual(
      expect.arrayContaining(["excluded", "wrong-stage", "unrelated"]),
    );
  });

  it("supports stable ties, configurable weights, and threshold validation", () => {
    const first = catalogNote({ id: "a" });
    const second = catalogNote({ id: "b" });
    const result = selectMemories([second, first], task, {
      weights: { ...defaultScoringWeights, path: 0, trigger: 0 },
      minimumScore: 0.2,
    });
    expect(result.selected.map((item) => item.note.metadata.id)).toEqual([
      "a",
      "b",
    ]);
    expect(
      selectMemories([first, second], task, { maxNotes: 1 }).excluded[0]
        ?.reason,
    ).toBe("Maximum note count reached");
    expect(() => selectMemories([first], task, { minimumScore: -0.1 })).toThrow(
      RangeError,
    );
    expect(
      selectMemories([first], task, { minimumScore: 1 }).excluded[0]?.reason,
    ).toContain("below threshold");
    expect(() => selectMemories([first], task, { minimumScore: 1.1 })).toThrow(
      RangeError,
    );
    expect(() => selectMemories([first], task, { maxNotes: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      selectMemories([first], task, {
        weights: {
          scope: 0,
          domain: 0,
          path: 0,
          trigger: 0,
          priority: 0,
          workflowStage: 0,
        },
      }),
    ).toThrow();
    expect(
      globMatches("src/**/api/*.ts", "src/features/orders/api/action.ts"),
    ).toBe(true);
    expect(globMatches("src/**/api/*.ts", "src/api/action.ts")).toBe(true);
    expect(globMatches("src\\**\\api\\*.ts", "src/api/action.ts")).toBe(true);
    expect(globMatches("src/*.ts", "src/nested/action.ts")).toBe(false);
  });

  it("does not promote a critical note without a relevance match", () => {
    const note = catalogNote({
      id: "critical",
      domains: ["other"],
      priority: "critical",
    });
    expect(
      selectMemories([note], {
        ...task,
        domains: [],
        affectedPaths: [],
        keywords: [],
      }).selected,
    ).toHaveLength(0);
  });

  it("supports global and module scope, critical priority, and workflow matching", () => {
    const global = catalogNote({
      id: "global",
      scope: ["global"],
      domains: ["validation"],
      priority: "critical",
      workflow_stages: ["build"],
    });
    const module = catalogNote({
      id: "module",
      scope: ["module"],
      domains: ["other"],
      applies_to: ["src/**/api/*.ts"],
    });
    const wrongProject = catalogNote({
      id: "wrong-project",
      domains: ["validation"],
    });
    const result = selectMemories(
      [global, module, wrongProject],
      { ...task, projectId: "repo-a" },
      { projectId: "repo-b" },
    );
    expect(result.selected.map((item) => item.note.metadata.id)).toEqual([
      "global",
      "module",
    ]);
    expect(result.selected[0]?.contributions.scope).toBeCloseTo(0.16);
    expect(result.selected[0]?.reasons).toContain(
      "Critical priority increased the score",
    );
    expect(
      result.excluded.find((item) => item.id === "wrong-project")?.reason,
    ).toBe("Scope does not match the task");
    expect(
      selectMemories([global], { ...task, workflowStage: undefined })
        .excluded[0]?.reason,
    ).toBe("Workflow stage does not match the task");
  });
});

describe("dependency resolution", () => {
  it("resolves transitive dependencies once and before dependents", () => {
    const root = catalogNote({ id: "root", dependencies: ["middle"] });
    const middle = catalogNote({ id: "middle", dependencies: ["base"] });
    const base = catalogNote({ id: "base" });
    expect(resolveDependencies(["root", "base"], [root, middle, base])).toEqual(
      ["base", "middle", "root"],
    );
  });

  it("reports missing and circular dependencies explicitly", () => {
    expect(() => resolveDependencies(["missing"], [])).toThrow(
      DependencyResolutionError,
    );
    const a = catalogNote({ id: "a", dependencies: ["b"] });
    const b = catalogNote({ id: "b", dependencies: ["a"] });
    expect(() => resolveDependencies(["a"], [a, b])).toThrow(
      /Circular memory dependency/,
    );
  });
});

describe("context assembly", () => {
  it("includes complete dependency groups or excludes them whole when the budget is short", () => {
    const dependency = catalogNote({ id: "base" });
    const parent = catalogNote({ id: "action", dependencies: ["base"] });
    const docs = new Map([
      [
        "base",
        { id: "base", metadata: dependency.metadata, body: "BASE BODY\n" },
      ],
      [
        "action",
        { id: "action", metadata: parent.metadata, body: "ACTION BODY\n" },
      ],
    ]);
    const estimator = new ApproximateTokenEstimator(1);
    const fits = assembleContext(["base", "action"], docs, estimator, {
      tokenBudget: 200,
      selectedNoteIds: ["action"],
    });
    expect(fits.includedNoteIds).toEqual(["base", "action"]);
    expect(fits.content).toContain("BASE BODY\n");
    expect(fits.content).toContain("ACTION BODY\n");

    const excluded = assembleContext(["base", "action"], docs, estimator, {
      tokenBudget: 20,
      selectedNoteIds: ["action"],
    });
    expect(excluded.includedNoteIds).toEqual([]);
    expect(excluded.excludedNotes[0]?.reason).toMatch(/dependencies exceed/);
  });

  it("includes explicitly loaded roots and rejects invalid budgets", () => {
    const note = catalogNote({ id: "one" });
    const doc = { id: "one", metadata: note.metadata, body: "verbatim\n\n" };
    const result = assembleContext(
      ["one"],
      new Map([["one", doc]]),
      new ApproximateTokenEstimator(),
      { tokenBudget: 200, includeMetadata: true, selectedNoteIds: ["one"] },
    );
    expect(result.includedNoteIds).toEqual(["one"]);
    expect(result.content).toContain("verbatim\n\n");
    expect(result.content).toContain('"id":"one"');
    expect(() =>
      assembleContext([], new Map(), new ApproximateTokenEstimator(), {
        tokenBudget: 0,
        selectedNoteIds: [],
      }),
    ).toThrow(RangeError);
    expect(() =>
      assembleContext([], new Map(), new ApproximateTokenEstimator(), {
        tokenBudget: 10,
        reserveTokens: 10,
        selectedNoteIds: [],
      }),
    ).toThrow(RangeError);

    const missing = assembleContext(
      ["one"],
      new Map(),
      new ApproximateTokenEstimator(),
      { tokenBudget: 50, selectedNoteIds: ["one"] },
    );
    expect(missing.excludedNotes[0]?.reason).toContain("could not be loaded");
  });

  it("deduplicates shared dependencies and preserves their resolution ordering", () => {
    const first = catalogNote({
      id: "first",
      dependencies: ["z-dep", "a-dep"],
    });
    const second = catalogNote({ id: "second", dependencies: ["a-dep"] });
    const a = catalogNote({ id: "a-dep" });
    const z = catalogNote({ id: "z-dep" });
    const documents = new Map(
      [first, second, a, z].map((note) => [
        note.metadata.id,
        {
          id: note.metadata.id,
          metadata: note.metadata,
          body: `${note.metadata.id}\n`,
        },
      ]),
    );
    const result = assembleContext(
      ["a-dep", "z-dep", "first", "second"],
      documents,
      new ApproximateTokenEstimator(),
      { tokenBudget: 500, selectedNoteIds: ["first", "second"] },
    );
    expect(result.includedNoteIds).toEqual([
      "a-dep",
      "z-dep",
      "first",
      "second",
    ]);
    expect(result.content.match(/a-dep\n/g)).toHaveLength(1);
  });
});
