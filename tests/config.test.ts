import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("configuration", () => {
  it("loads defaults and validates environment-provided values", () => {
    const config = loadConfig({}, "/workspace/project");
    expect(config.memoryDirectory).toBe("/workspace/project/memory");
    expect(config.defaultTokenBudget).toBe(4000);
    expect(config.stateDirectory).toBe("/workspace/project/.context-forge");

    const workspaceRelative = loadConfig(
      {
        MEMORY_DIRECTORY: "./.agent/memory",
        MEMORY_STATE_DIRECTORY: "../shared-state",
      },
      "/workspace/project",
    );
    expect(workspaceRelative.memoryDirectory).toBe(
      "/workspace/project/.agent/memory",
    );
    expect(workspaceRelative.stateDirectory).toBe("/workspace/shared-state");

    const custom = loadConfig(
      {
        MEMORY_TOKEN_BUDGET: "2000",
        MEMORY_MINIMUM_SCORE: "0.5",
        MEMORY_IGNORED_PATTERNS: ".git,generated",
      },
      "/tmp",
    );
    expect(custom.defaultTokenBudget).toBe(2000);
    expect(custom.minimumScore).toBe(0.5);
    expect(custom.ignoredPatterns).toEqual([".git", "generated"]);
    expect(() =>
      loadConfig({ MEMORY_TOKEN_BUDGET: "invalid" }, "/tmp"),
    ).toThrow();
    expect(() =>
      loadConfig({ MEMORY_RESERVE_TOKENS: "4000" }, "/tmp"),
    ).toThrow();
  });
});
