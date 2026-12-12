import { Client } from "@modelcontextprotocol/client";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/client/stdio";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryService } from "../src/application/memory-service.js";
import { ApproximateTokenEstimator } from "../src/infrastructure/approximate-token-estimator.js";
import { MarkdownMemoryRepository } from "../src/infrastructure/filesystem/markdown-memory-repository.js";
import { JsonExecutionStateRepository } from "../src/infrastructure/json-execution-state-repository.js";
import { Sha256TaskFingerprinter } from "../src/infrastructure/sha256-task-fingerprinter.js";
import { createMemoryMcpServer } from "../src/presentation/mcp/server.js";
import { markdownNote } from "./helpers.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("MCP protocol integration", () => {
  it("registers and invokes tools using the official client over in-memory transport", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "context-forge-mcp-"));
    temporaryDirectories.push(root);
    const memoryDirectory = path.join(root, "memory");
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(memoryDirectory),
    );
    await writeFile(
      path.join(memoryDirectory, "validation.md"),
      markdownNote(
        { id: "validation", domains: ["validation"] },
        "# Preserve complete note.\n",
      ),
    );
    const memory = new MemoryService(
      new MarkdownMemoryRepository({ memoryDirectory }),
      new ApproximateTokenEstimator(),
      new JsonExecutionStateRepository(path.join(root, "state")),
      {},
      new Sha256TaskFingerprinter(),
    );
    const server = createMemoryMcpServer(memory);
    const client = new Client({ name: "memory-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "memory_catalog",
        "memory_select",
        "memory_load",
        "memory_prepare_context",
        "memory_refresh",
      ]);

      const catalog = await client.callTool({
        name: "memory_catalog",
        arguments: {},
      });
      expect(catalog.isError).not.toBe(true);
      expect(catalog.structuredContent).toMatchObject({
        notes: [{ id: "validation", validationStatus: "valid" }],
      });
      expect(JSON.stringify(catalog.structuredContent)).not.toContain(
        "Preserve complete note",
      );

      const taskInput = {
        intent: "implement",
        domains: ["validation"],
        keywords: [],
        affectedPaths: [],
      };
      const selected = await client.callTool({
        name: "memory_select",
        arguments: { task: taskInput, tokenBudget: 500 },
      });
      expect(selected.isError).not.toBe(true);
      expect(selected.structuredContent).toMatchObject({
        selected: [{ id: "validation" }],
      });

      const loaded = await client.callTool({
        name: "memory_load",
        arguments: { noteIds: ["validation"] },
      });
      expect(loaded.isError).not.toBe(true);
      expect(loaded.structuredContent).toMatchObject({
        includedNoteIds: ["validation"],
      });
      expect(JSON.stringify(loaded.structuredContent)).toContain(
        "# Preserve complete note.",
      );

      const refreshedCatalog = await client.callTool({
        name: "memory_refresh",
        arguments: { force: true, validate: true },
      });
      expect(refreshedCatalog.structuredContent).toMatchObject({
        discoveredNotes: 1,
        validNotes: 1,
        validated: true,
      });

      const prepared = await client.callTool({
        name: "memory_prepare_context",
        arguments: {
          task: taskInput,
          tokenBudget: 500,
        },
      });
      expect(prepared.isError).not.toBe(true);
      expect(prepared.structuredContent).toMatchObject({
        includedNoteIds: ["validation"],
      });
      expect(JSON.stringify(prepared.structuredContent)).toContain(
        "# Preserve complete note.",
      );

      const invalid = await client.callTool({
        name: "memory_load",
        arguments: { noteIds: ["../etc/passwd"] },
      });
      expect(invalid.isError).toBe(true);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it("runs the built-independent stdio entry point with no stdout diagnostics", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "context-forge-stdio-"));
    temporaryDirectories.push(root);
    const memoryDirectory = path.join(root, "memory");
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(memoryDirectory),
    );
    await writeFile(
      path.join(memoryDirectory, "validation.md"),
      markdownNote({ id: "validation", domains: ["validation"] }),
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["node_modules/tsx/dist/cli.mjs", "src/index.ts"],
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        MEMORY_DIRECTORY: memoryDirectory,
        MEMORY_STATE_DIRECTORY: path.join(root, "state"),
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-test-client", version: "1.0.0" });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(5);
      expect(transport.pid).toBeTypeOf("number");
    } finally {
      await client.close();
    }
  });
});
