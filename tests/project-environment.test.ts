import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { loadProjectEnvironment } from "../src/infrastructure/project-environment.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "context-forge-env-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("project environment", () => {
  it("loads project settings and resolves their paths from the project root", async () => {
    const root = await temporaryDirectory();
    await writeFile(
      path.join(root, ".env"),
      'MEMORY_DIRECTORY="./.ai-memory"\nMEMORY_TOKEN_BUDGET=2500\n',
    );
    const inherited = {
      MEMORY_DIRECTORY: "./shared-memory",
      EXISTING_SETTING: "preserved",
    };

    const environment = await loadProjectEnvironment(root, inherited);

    expect(environment).toMatchObject({
      MEMORY_DIRECTORY: "./.ai-memory",
      MEMORY_TOKEN_BUDGET: "2500",
      EXISTING_SETTING: "preserved",
    });
    expect(inherited.MEMORY_DIRECTORY).toBe("./shared-memory");

    const config = loadConfig(environment, root);
    expect(config.memoryDirectory).toBe(path.join(root, ".ai-memory"));
    expect(config.stateDirectory).toBe(path.join(root, ".context-forge"));
    expect(config.defaultTokenBudget).toBe(2500);
  });

  it("keeps inherited values when the project has no .env file", async () => {
    const root = await temporaryDirectory();
    const inherited = { MEMORY_DIRECTORY: "./inherited" };

    await expect(
      loadProjectEnvironment(root, inherited),
    ).resolves.toMatchObject(inherited);
  });

  it("surfaces non-missing project environment file errors", async () => {
    const root = await temporaryDirectory();
    const notDirectory = path.join(root, "not-a-directory");
    await writeFile(notDirectory, "file");

    await expect(loadProjectEnvironment(notDirectory)).rejects.toThrow(
      "Unable to read project environment file",
    );
  });
});
