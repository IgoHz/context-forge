import type { CatalogSnapshot, MemoryDocument } from "../domain/types.js";

export interface MemoryRepository {
  refresh(force?: boolean): Promise<CatalogSnapshot>;
  readNote(id: string): Promise<MemoryDocument>;
}

export interface ExecutionMemoryState {
  readonly executionId: string;
  readonly taskFingerprint: string;
  readonly selectedMemoryIds: readonly string[];
  readonly memoryVersion: string;
  readonly estimatedTokens: number;
  readonly updatedAt: string;
}

export interface ExecutionStateRepository {
  read(executionId: string): Promise<ExecutionMemoryState | undefined>;
  write(state: ExecutionMemoryState): Promise<void>;
  delete(executionId: string): Promise<void>;
}

export interface MemoryReranker {
  rerank(input: {
    readonly task: import("../domain/types.js").TaskDescriptor;
    readonly candidates: readonly import("../domain/types.js").CatalogNote[];
  }): Promise<readonly string[]>;
}

export interface TaskFingerprinter {
  fingerprint(task: import("../domain/types.js").TaskDescriptor): string;
}
