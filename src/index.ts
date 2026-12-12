import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { MemoryService } from "./application/memory-service.js";
import { ApproximateTokenEstimator } from "./infrastructure/approximate-token-estimator.js";
import { MarkdownMemoryRepository } from "./infrastructure/filesystem/markdown-memory-repository.js";
import { JsonExecutionStateRepository } from "./infrastructure/json-execution-state-repository.js";
import { loadProjectEnvironment } from "./infrastructure/project-environment.js";
import { Sha256TaskFingerprinter } from "./infrastructure/sha256-task-fingerprinter.js";
import { createMemoryMcpServer } from "./presentation/mcp/server.js";

const projectRoot = process.cwd();
const projectEnvironment = await loadProjectEnvironment(projectRoot);
const config = loadConfig(projectEnvironment, projectRoot);
const memoryRepository = new MarkdownMemoryRepository({
  memoryDirectory: config.memoryDirectory,
  ignoredPatterns: config.ignoredPatterns,
  maxNoteSizeBytes: config.maxNoteSizeBytes,
});
const stateRepository = new JsonExecutionStateRepository(config.stateDirectory);
const memoryService = new MemoryService(
  memoryRepository,
  new ApproximateTokenEstimator(config.charactersPerToken),
  stateRepository,
  {
    defaultTokenBudget: config.defaultTokenBudget,
    minimumScore: config.minimumScore,
    maxNotes: config.maxNotes,
    scoringWeights: config.scoringWeights,
    reserveTokens: config.reserveTokens,
    ...(config.projectId === undefined ? {} : { projectId: config.projectId }),
  },
  new Sha256TaskFingerprinter(),
);

await serveStdio(() => createMemoryMcpServer(memoryService));
