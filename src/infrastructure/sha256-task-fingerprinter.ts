import { createHash } from "node:crypto";
import type { TaskDescriptor } from "../domain/types.js";
import type { TaskFingerprinter } from "../application/ports.js";

export class Sha256TaskFingerprinter implements TaskFingerprinter {
  fingerprint(task: TaskDescriptor): string {
    const canonical = {
      intent: task.intent,
      domains: [...task.domains].sort(),
      keywords: [...task.keywords].sort(),
      affectedPaths: [...task.affectedPaths].sort(),
      workflowStage: task.workflowStage ?? null,
      description: task.description ?? null,
      projectId: task.projectId ?? null,
    };
    return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  }
}
