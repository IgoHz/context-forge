import path from "node:path";
import { z } from "zod/v4";
import { scoringWeightsSchema } from "./domain/types.js";
import { defaultScoringWeights } from "./domain/selector.js";

const configSchema = z
  .object({
    memoryDirectory: z.string().min(1),
    stateDirectory: z.string().min(1),
    defaultTokenBudget: z.number().int().positive(),
    minimumScore: z.number().min(0).max(1),
    maxNotes: z.number().int().positive(),
    scoringWeights: scoringWeightsSchema,
    ignoredPatterns: z.array(z.string()),
    maxNoteSizeBytes: z.number().int().positive(),
    reserveTokens: z.number().int().nonnegative(),
    charactersPerToken: z.number().positive(),
    projectId: z.string().min(1).optional(),
  })
  .strict()
  .refine((config) => config.reserveTokens < config.defaultTokenBudget, {
    message: "reserveTokens must be smaller than defaultTokenBudget",
    path: ["reserveTokens"],
  });

export type MemorySystemConfig = Readonly<z.infer<typeof configSchema>>;

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): MemorySystemConfig {
  const weightsJson = env["MEMORY_SCORING_WEIGHTS"];
  const parsedWeights =
    weightsJson === undefined
      ? defaultScoringWeights
      : scoringWeightsSchema.parse(JSON.parse(weightsJson) as unknown);
  return configSchema.parse({
    memoryDirectory: path.resolve(cwd, env["MEMORY_DIRECTORY"] ?? "./memory"),
    stateDirectory: path.resolve(
      cwd,
      env["MEMORY_STATE_DIRECTORY"] ?? "./.context-forge",
    ),
    defaultTokenBudget: parseInteger(env["MEMORY_TOKEN_BUDGET"], 4000),
    minimumScore: parseFloatValue(env["MEMORY_MINIMUM_SCORE"], 0.25),
    maxNotes: parseInteger(env["MEMORY_MAX_NOTES"], 20),
    scoringWeights: parsedWeights,
    ignoredPatterns: (
      env["MEMORY_IGNORED_PATTERNS"] ?? ".git,node_modules,.context-forge"
    )
      .split(",")
      .map((pattern) => pattern.trim())
      .filter(Boolean),
    maxNoteSizeBytes: parseInteger(
      env["MEMORY_MAX_NOTE_SIZE_BYTES"],
      512 * 1024,
    ),
    reserveTokens: parseInteger(env["MEMORY_RESERVE_TOKENS"], 0),
    charactersPerToken: parseFloatValue(env["MEMORY_CHARACTERS_PER_TOKEN"], 4),
    ...(env["MEMORY_PROJECT_ID"] === undefined
      ? {}
      : { projectId: env["MEMORY_PROJECT_ID"] }),
  });
}

function parseInteger(value: string | undefined, defaultValue: number): number {
  if (value === undefined) return defaultValue;
  if (!/^\d+$/.test(value))
    throw new Error(`Expected a non-negative integer, received "${value}"`);
  return Number(value);
}

function parseFloatValue(
  value: string | undefined,
  defaultValue: number,
): number {
  if (value === undefined) return defaultValue;
  const parsed = Number(value);
  if (!Number.isFinite(parsed))
    throw new Error(`Expected a finite number, received "${value}"`);
  return parsed;
}
