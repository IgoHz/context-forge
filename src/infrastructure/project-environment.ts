import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "dotenv";

export async function loadProjectEnvironment(
  projectRoot = process.cwd(),
  inheritedEnvironment: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const envFile = path.resolve(projectRoot, ".env");
  let contents: string;

  try {
    contents = await readFile(envFile, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { ...inheritedEnvironment };
    }

    throw new Error(`Unable to read project environment file "${envFile}"`, {
      cause: error,
    });
  }

  return { ...inheritedEnvironment, ...parse(contents) };
}
