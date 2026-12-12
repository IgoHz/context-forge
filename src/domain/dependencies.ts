import type { CatalogNote } from "./types.js";

export class DependencyResolutionError extends Error {
  constructor(
    message: string,
    readonly noteIds: readonly string[],
  ) {
    super(message);
    this.name = "DependencyResolutionError";
  }
}

export function resolveDependencies(
  roots: readonly string[],
  notes: readonly CatalogNote[],
): readonly string[] {
  const byId = new Map(notes.map((note) => [note.metadata.id, note]));
  const state = new Map<string, "visiting" | "visited">();
  const ordered: string[] = [];
  const stack: string[] = [];

  function visit(id: string): void {
    const currentState = state.get(id);
    if (currentState === "visited") return;
    if (currentState === "visiting") {
      const start = stack.indexOf(id);
      throw new DependencyResolutionError(
        `Circular memory dependency: ${[...stack.slice(start), id].join(" -> ")}`,
        [...stack.slice(start), id],
      );
    }
    const note = byId.get(id);
    if (note === undefined) {
      throw new DependencyResolutionError(`Missing memory dependency "${id}"`, [
        id,
      ]);
    }

    state.set(id, "visiting");
    stack.push(id);
    for (const dependencyId of [...note.metadata.dependencies].sort())
      visit(dependencyId);
    stack.pop();
    state.set(id, "visited");
    ordered.push(id);
  }

  for (const root of roots) visit(root);
  return ordered;
}
