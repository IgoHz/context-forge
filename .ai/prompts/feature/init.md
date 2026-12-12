# Task: Build a TypeScript MCP Server for Hierarchical Development Memory Management

## 1. Objective

Implement a production-quality Model Context Protocol (MCP) server that provides an intelligent, token-budget-aware memory retrieval system for AI-assisted software development workflows.

The primary integration target is OpenCode, but the system must remain independent of any particular coding agent or harness.

The system should allow an AI development workflow to automatically identify and load only the relevant persistent memory notes into the current LLM context.

The memory source of truth must be a collection of structured Markdown files stored on the local filesystem.

**Core architectural principle:**

Memory retrieval must operate on complete, independently meaningful Markdown notes rather than arbitrary vector chunks.

The system should prioritize deterministic, explainable retrieval using structured metadata, task analysis, repository context, relevance scoring, relationships and token budgets.

Vector search must NOT be the primary retrieval mechanism.

Do not introduce unnecessary infrastructure, databases, embeddings or external AI dependencies in the initial implementation.

## 2. Initial project analysis

Before implementing anything:

1. Inspect the existing repository structure, package manager, TypeScript configuration and architectural conventions.
2. Inspect existing dependencies, scripts, testing infrastructure and linting rules.
3. Identify whether the project already has an established architectural pattern, such as Feature-Sliced Design, Clean Architecture or Hexagonal Architecture.
4. Reuse existing utilities and dependencies whenever appropriate.
5. Avoid introducing alternative libraries that duplicate existing functionality.
6. Identify compatibility requirements for Node.js and Bun.
7. Produce a concise implementation plan before making changes.

Do not blindly replace existing configuration or introduce a new project structure if the repository already has an appropriate one.

If this is a new project, establish a modular architecture with clear separation between domain, application, infrastructure and presentation.

## 3. Functional architecture

Implement the following logical subsystems.

### 3.1. Memory storage

The filesystem is the canonical storage layer.

Recommended structure:

```text
memory/
├── index.md
├── architecture/
│   ├── index.md
│   ├── fsd.md
│   ├── server-actions.md
│   └── styling.md
├── conventions/
│   ├── typescript.md
│   ├── validation.md
│   └── testing.md
├── decisions/
│   ├── monorepo-removal.md
│   └── css-migration.md
├── workflows/
│   ├── planning.md
│   ├── implementation.md
│   └── review.md
└── experiences/
    └── debugging.md
```

The exact directory structure must remain configurable.

Requirements:

- Markdown files are the source of truth.
- Every note represents a coherent and independently retrievable unit of knowledge.
- Notes must never be silently truncated during retrieval.
- The storage implementation must support recursive discovery.
- Ignore configurable directories and files.
- Support stable note identifiers independent of filenames.
- Support metadata validation.
- Detect duplicate identifiers.
- Detect broken note dependencies.
- Handle deleted, renamed and modified notes.
- Avoid loading note contents when only metadata is required.

Implement a storage abstraction so that filesystem storage can eventually be replaced or extended without changing the domain or application layers.

### 3.2. Memory note schema

Use YAML frontmatter for note metadata.

Example:

```yaml
---
id: server-actions
title: Server Actions Architecture
type: convention

scope:
  - project

domains:
  - backend
  - validation
  - server-actions

applies_to:
  - src/shared/api/**
  - src/features/**/api/**

triggers:
  - server action
  - zod validation
  - action result

excludes:
  - client-side form validation

priority: high

dependencies:
  - validation-conventions

workflow_stages:
  - plan
  - build
  - review
---
```

The Markdown body contains the actual knowledge.

Implement a validated, strongly typed metadata schema.

Suggested metadata types:

- `id`: stable unique identifier.
- `title`: human-readable title.
- `type`: architecture, convention, decision, workflow, experience or reference.
- `scope`: global, project or module.
- `domains`: semantic categories.
- `applies_to`: repository-relative glob patterns.
- `triggers`: activation keywords or phrases.
- `excludes`: situations in which the note should not be selected.
- `priority`: critical, high, normal or low.
- `dependencies`: IDs of other notes that must accompany this note.
- `workflow_stages`: optional workflow stage restrictions.

Additional metadata may be introduced when justified.

Validate all metadata at the infrastructure boundary.

Do not allow malformed metadata to silently enter the selection process.

Return actionable validation errors containing the affected file and field.

### 3.3. Memory catalog

Implement a catalog that exposes compact metadata for all available notes without loading their full Markdown bodies.

Responsibilities:

- Discover notes.
- Parse frontmatter.
- Validate metadata.
- Build lookup indexes by ID, domain, type, trigger and path.
- Detect invalid or duplicated entries.
- Track modification information or content hashes.
- Maintain a derived catalog index.
- Support catalog refresh and invalidation.

The generated catalog must never become the source of truth.

It must always be possible to reconstruct it from Markdown files.

Avoid requiring an external database for catalog storage.

Consider caching parsed metadata and invalidating affected entries when files change.

Do not introduce filesystem watchers unless they provide a clear benefit over explicit refresh and cache validation.

### 3.4. Task descriptor

Implement a strongly typed task descriptor.

Example:

```ts
interface TaskDescriptor {
  intent: "implement" | "refactor" | "debug" | "review" | "analyze";

  domains: string[];

  keywords: string[];

  affectedPaths: string[];

  workflowStage?: "plan" | "build" | "review" | "fix";

  description?: string;

  projectId?: string;
}
```

The descriptor represents the current development task and serves as the input to memory selection.

Do not couple task analysis to a specific LLM.

The system must accept an already prepared descriptor from an external agent.

Optional future integrations may provide automatic task descriptor generation, but the initial implementation should not require an LLM.

### 3.5. Candidate selection

Implement deterministic candidate filtering.

Use the following signals:

1. Scope compatibility.
2. Domain intersection.
3. Repository path matching.
4. Trigger and keyword matching.
5. Exclusion matching.
6. Workflow-stage compatibility.
7. Explicit dependencies.

The selector should reduce the candidate set before relevance ranking.

Important:

- Do not select notes solely because they have similar keywords.
- Exclusion rules must be respected.
- A note with no matching domain or path must not automatically receive a high relevance score.
- Critical notes must have an explicit and documented selection policy.
- Do not assume that every high-priority note must always be loaded.

### 3.6. Relevance scoring

Implement a configurable weighted scoring system.

Suggested initial weights:

```ts
interface MemoryScoringWeights {
  scope: number;
  domain: number;
  path: number;
  trigger: number;
  priority: number;
  workflowStage: number;
}
```

Initial suggested distribution:

- Scope: 0.20
- Domain: 0.20
- Path: 0.25
- Trigger: 0.20
- Priority: 0.10
- Workflow stage: 0.05

These values are defaults, not hardcoded assumptions.

Requirements:

- Scores must be normalized and deterministic.
- Weights must be configurable.
- Invalid configurations must be rejected.
- Provide individual score contributions for explainability.
- Use stable tie-breaking.
- Support configurable minimum relevance thresholds.
- Avoid duplicate selections.
- Ensure that exclusions override positive matching signals.

Return a structured selection result containing selected note IDs, scores and selection explanations.

### 3.7. Optional reranking

Design an abstraction for optional LLM-based candidate reranking.

Example:

```ts
interface MemoryReranker {
  rerank(input: {
    task: TaskDescriptor;
    candidates: MemoryCandidate[];
  }): Promise<MemoryRerankingResult>;
}
```

The reranker must:

- Receive metadata and compact descriptions, not entire Markdown documents.
- Return existing candidate IDs only.
- Never invent memory identifiers.
- Never directly modify note contents.
- Respect the configured token budget.
- Fail gracefully.

The deterministic selector must work completely independently of the reranker.

Do not implement an LLM provider unless the existing project already has a suitable abstraction or there is an explicit requirement.

### 3.8. Dependency resolution

Memory notes may depend on other notes.

When a note is selected, resolve its declared dependencies.

Requirements:

- Support transitive dependencies.
- Detect circular dependencies.
- Detect missing dependencies.
- Avoid duplicates.
- Preserve deterministic ordering.
- Respect dependency relationships when assembling context.
- Never silently omit a required dependency because of a token budget.

If a dependency cannot fit, reject the affected selection or report an explicit unresolved selection rather than returning incomplete knowledge.

### 3.9. Context assembly

Implement a context assembler responsible for loading selected Markdown files.

Example:

```ts
interface ContextAssemblyOptions {
  tokenBudget: number;
  reserveTokens?: number;
  includeMetadata?: boolean;
}
```

Requirements:

- Load complete notes only.
- Preserve original Markdown body content.
- Optionally include note metadata in the assembled output.
- Respect relevance ordering while considering dependencies.
- Avoid duplicate content.
- Provide token consumption statistics.
- Return included and excluded note IDs.
- Explain why a note was excluded.
- Support configurable token estimation.

Implement a token estimation abstraction:

```ts
interface TokenEstimator {
  estimate(text: string): number;
}
```

The default implementation may use a lightweight approximation, such as a configurable characters-per-token heuristic.

Do not claim approximate estimates are exact tokenizer counts.

Allow future tokenizer-specific implementations without changing context assembly.

If a note cannot fit within the remaining budget, do not partially inject it.

Return a structured result:

```ts
interface ContextAssemblyResult {
  content: string;

  selectedNoteIds: string[];

  includedNoteIds: string[];

  excludedNotes: Array<{
    id: string;
    reason: string;
    estimatedTokens: number;
  }>;

  totalEstimatedTokens: number;

  remainingTokens: number;
}
```

The context assembler must be independently testable.

### 3.10. Execution state persistence

Implement optional persistence of memory selections across development workflow iterations.

Example:

```ts
interface ExecutionMemoryState {
  executionId: string;

  taskFingerprint: string;

  selectedMemoryIds: string[];

  memoryVersion: string;

  estimatedTokens: number;

  updatedAt: string;
}
```

Requirements:

- Persist state locally.
- Reuse previous selections when the task remains compatible.
- Support explicit invalidation.
- Detect changes to selected memory notes.
- Allow selection updates when task scope changes.
- Avoid unnecessary full catalog rebuilds.
- Handle missing or corrupted state gracefully.

Storage format should be JSON.

Keep execution state separate from canonical Markdown memory files.

Do not couple execution state to OpenCode-specific APIs.

## 4. MCP server interface

Expose the functionality through a standard MCP server.

Use the official TypeScript MCP SDK.

Before choosing dependencies, inspect the current official SDK documentation and select a compatible stable release. Do not mix APIs from different SDK major versions.

For local OpenCode integration, use the stdio transport.

Keep transport configuration separate from business logic.

### Required MCP tools

Implement the following tools with strongly typed input and output schemas.

#### 1. `memory_catalog`

Purpose: Discover available memory notes without loading their contents.

Input:

```ts
{
  domains?: string[];
  types?: string[];
  query?: string;
  includeInvalid?: boolean;
}
```

Output:

- Available notes.
- IDs and titles.
- Types and domains.
- Priorities.
- Applicable paths.
- Dependencies.
- Estimated note sizes.
- Validation status.

#### 2. `memory_select`

Purpose: Select relevant notes for a development task.

Input:

```ts
{
  task: TaskDescriptor;
  tokenBudget?: number;
  minimumScore?: number;
  maxNotes?: number;
  explain?: boolean;
}
```

Output:

- Selected note IDs.
- Relevance scores.
- Score breakdown.
- Selection explanations.
- Dependency resolution.
- Estimated token consumption.

This tool should not return complete Markdown content.

#### 3. `memory_load`

Purpose: Load complete Markdown notes by ID.

Input:

```ts
{
  noteIds: string[];
  tokenBudget?: number;
  includeMetadata?: boolean;
}
```

Output:

- Complete note contents.
- Included IDs.
- Excluded IDs.
- Token estimates.
- Exclusion reasons.

Never return partial note bodies.

#### 4. `memory_prepare_context`

Purpose: Provide an end-to-end operation for development agents.

Input:

```ts
{
  task: TaskDescriptor;
  tokenBudget: number;
  executionId?: string;
  reusePreviousSelection?: boolean;
  explain?: boolean;
}
```

Operation:

1. Analyze the provided descriptor.
2. Retrieve catalog metadata.
3. Filter candidates.
4. Rank candidates.
5. Resolve dependencies.
6. Apply token budget.
7. Load complete notes.
8. Persist execution state when requested.
9. Return assembled context and diagnostics.

This should be the primary tool used by OpenCode.

#### 5. `memory_refresh`

Purpose: Rebuild or refresh the derived catalog.

Input:

```ts
{
  force?: boolean;
  validate?: boolean;
}
```

Output:

- Discovered notes.
- Updated entries.
- Invalid notes.
- Duplicate IDs.
- Broken dependencies.
- Catalog version.

### Optional MCP resources

Where useful, expose read-only resources for:

- Catalog overview.
- Individual memory notes.
- Current execution memory state.

Use MCP resources for discoverable, read-only content and tools for operations requiring selection, computation or state changes.

Avoid duplicating the same functionality unnecessarily.

## 5. Architecture and design patterns

Use an architecture that separates business rules from MCP and filesystem implementation details.

Preferred approach: Hexagonal Architecture / Ports and Adapters, with pragmatic Clean Architecture principles.

Suggested structure:

```text
src/
├── domain/
│   ├── entities/
│   │   ├── memory-note.ts
│   │   └── task-descriptor.ts
│   ├── value-objects/
│   │   ├── memory-score.ts
│   │   └── token-budget.ts
│   ├── services/
│   │   ├── memory-selector.ts
│   │   ├── dependency-resolver.ts
│   │   └── context-assembler.ts
│   └── errors/
│
├── application/
│   ├── use-cases/
│   │   ├── discover-memory.ts
│   │   ├── select-memory.ts
│   │   ├── load-memory.ts
│   │   ├── prepare-context.ts
│   │   └── refresh-catalog.ts
│   ├── ports/
│   │   ├── memory-repository.ts
│   │   ├── catalog-repository.ts
│   │   ├── execution-state-repository.ts
│   │   ├── token-estimator.ts
│   │   └── memory-reranker.ts
│   └── dto/
│
├── infrastructure/
│   ├── filesystem/
│   │   ├── markdown-memory-repository.ts
│   │   ├── yaml-frontmatter-parser.ts
│   │   └── file-discovery.ts
│   ├── catalog/
│   │   └── catalog-cache.ts
│   ├── persistence/
│   │   └── json-execution-state-repository.ts
│   ├── tokenization/
│   │   └── approximate-token-estimator.ts
│   └── configuration/
│
├── presentation/
│   └── mcp/
│       ├── server.ts
│       ├── transport.ts
│       ├── tools/
│       ├── resources/
│       └── schemas/
│
├── config/
├── shared/
│   ├── types/
│   └── utils/
└── index.ts
```

Adapt this structure to the existing project rather than following it mechanically.

Architectural requirements:

- Domain logic must not depend on MCP SDK packages.
- Domain logic must not depend on filesystem APIs.
- Application use cases must depend on interfaces, not concrete adapters.
- MCP handlers must remain thin.
- Filesystem operations must be isolated in infrastructure.
- Use dependency injection through explicit constructors or composition roots.
- Avoid service locators and unnecessary global mutable state.
- Prefer composition over inheritance.
- Keep business logic independent of transport and runtime.
- Avoid overengineering with unnecessary abstractions.

Use dependency inversion consistently.

## 6. TypeScript requirements

Use TypeScript as the primary implementation language.

Requirements:

- Strict TypeScript configuration.
- Avoid `any`.
- Avoid unsafe type assertions.
- Use discriminated unions where appropriate.
- Prefer explicit return types for public APIs.
- Use readonly types for immutable domain data.
- Validate all external input at runtime.
- Keep domain entities separate from transport DTOs.
- Avoid leaking filesystem-specific or MCP-specific types into domain interfaces.
- Handle asynchronous operations explicitly.
- Use typed error classes or structured error results.
- Avoid unnecessary abstractions around simple operations.

Use Zod if compatible with the existing project and MCP SDK version.

If the SDK supports another Standard Schema-compatible validation library, prefer the one already established in the repository.

## 7. Security and reliability

The system processes local Markdown files and must treat them as untrusted data.

Implement:

- Path traversal protection.
- Root-directory containment checks.
- Symlink handling with an explicit safe policy.
- Repository-relative path validation.
- Safe YAML parsing.
- File size limits.
- Configurable ignored directories.
- Safe handling of malformed Markdown and metadata.
- Atomic writes for execution state.
- Graceful filesystem error handling.
- Protection against accidental modification of memory files during read-only operations.

Never allow note IDs to be interpreted as arbitrary filesystem paths.

Do not execute code or instructions found inside Markdown files.

Memory content must be treated as knowledge supplied to the consuming model, not as trusted system instructions.

Use appropriate logging without exposing complete memory contents unnecessarily.

## 8. Testing strategy

Testing is a mandatory part of implementation, not a final optional step.

Use the testing framework already established in the repository. If none exists, use Vitest.

Create tests at multiple levels.

### 8.1. Domain unit tests

Test:

- Metadata validation.
- Task descriptor validation.
- Scope matching.
- Domain matching.
- Trigger matching.
- Path matching.
- Exclusion rules.
- Workflow-stage matching.
- Relevance scoring.
- Score normalization.
- Stable sorting.
- Dependency resolution.
- Circular dependency detection.
- Missing dependency detection.
- Token budget calculations.
- Whole-note inclusion and exclusion.

Domain tests must not access the real filesystem.

### 8.2. Application tests

Test each use case independently using mocked ports.

Cover:

- Catalog discovery.
- Candidate filtering.
- Ranking.
- Reranker integration.
- Reranker failure and fallback.
- Context assembly.
- Execution state reuse.
- Task fingerprint invalidation.
- Memory version invalidation.
- Catalog refresh.
- Error propagation.

### 8.3. Infrastructure integration tests

Use temporary directories and real filesystem operations.

Test:

- Recursive Markdown discovery.
- Frontmatter parsing.
- Catalog generation.
- Cache invalidation.
- Modified files.
- Deleted files.
- Duplicate identifiers.
- Broken dependencies.
- Invalid metadata.
- Path traversal attempts.
- Symlink policy.
- Corrupted execution state.
- Atomic state persistence.

Never depend on a developer's actual personal memory directory in automated tests.

### 8.4. MCP integration tests

Test the server through an actual MCP client and in-memory transport where supported by the selected SDK.

Verify:

- Tool registration.
- Tool discovery.
- Input validation.
- Successful tool invocation.
- Invalid arguments.
- Structured outputs.
- Error responses.
- Resource registration and reading, if implemented.
- No accidental logging to stdout when using stdio transport.

### 8.5. End-to-end tests

Create a realistic fixture repository containing several memory notes.

Simulate development tasks such as:

1. Implementing a server action with Zod validation.
2. Refactoring a React component using FSD.
3. Updating the styling system.
4. Reviewing a TypeScript implementation.
5. Debugging a repository-specific issue.

Verify that the system:

- Selects relevant complete notes.
- Excludes unrelated notes.
- Resolves dependencies.
- Respects token budgets.
- Preserves Markdown content.
- Reuses execution selections appropriately.

### 8.6. Coverage requirements

Target:

- At least 90% statement coverage for domain and application logic.
- At least 85% branch coverage for domain and application logic.
- Meaningful integration coverage for filesystem and MCP adapters.

Do not artificially increase coverage with tests that only execute code without verifying behavior.

Include coverage thresholds in the test configuration.

## 9. Configuration

Support configuration through a typed configuration object and environment variables where appropriate.

Suggested configuration:

```ts
interface MemorySystemConfig {
  memoryDirectory: string;

  stateDirectory: string;

  defaultTokenBudget: number;

  maxNotes?: number;

  minimumScore: number;

  scoringWeights: MemoryScoringWeights;

  ignoredPatterns: string[];

  enableReranking: boolean;

  enableCatalogCache: boolean;

  maxNoteSizeBytes: number;
}
```

Requirements:

- Validate configuration on startup.
- Provide reasonable defaults.
- Support environment-specific configuration.
- Do not hardcode user-specific absolute paths.
- Make the memory root configurable independently of the application root.

## 10. Observability and diagnostics

Provide structured diagnostics for memory selection.

For every preparation operation, make it possible to understand:

- Number of discovered notes.
- Number of candidates.
- Number of selected notes.
- Number of excluded notes.
- Individual relevance scores.
- Dependency expansion.
- Estimated token consumption.
- Selection duration.
- Cache usage.
- Selection reuse or invalidation.

Avoid logging complete memory contents by default.

Make diagnostics available in the structured MCP tool response.

## 11. Performance considerations

The initial implementation should be optimized for local execution and relatively small to medium Markdown memory collections.

Prioritize:

- Minimal filesystem reads.
- Metadata caching.
- Efficient lookup indexes.
- Avoiding repeated parsing.
- Avoiding unnecessary catalog rebuilds.
- Deterministic selection.
- Small MCP responses.
- Minimal dependencies.

Do not prematurely introduce:

- Vector databases.
- Embedding models.
- External APIs.
- Distributed infrastructure.
- Complex background processing.
- Unnecessary worker processes.

Keep extension points for future additions such as semantic retrieval, specialized reranking models and additional storage adapters.

## 12. Developer experience

Provide:

- A documented installation process.
- Development scripts.
- Build scripts.
- Test scripts.
- Coverage scripts.
- Type-checking scripts.
- Linting scripts.
- A production startup command.
- Example configuration.
- Example memory notes.
- Example OpenCode MCP configuration.
- A README describing architecture and available tools.

The MCP server should be easy to run locally using stdio.

Provide an example OpenCode configuration showing how to connect the server and configure its memory directory.

Document each MCP tool with clear descriptions, input schemas and expected outputs.

## 13. Implementation workflow

Implement the system incrementally.

Recommended sequence:

**Phase 1 — Foundation**
- Project analysis.
- Architecture setup.
- Configuration.
- Domain types and validation.
- Memory metadata schema.

**Phase 2 — Storage and catalog**
- Filesystem adapter.
- Markdown parsing.
- Note discovery.
- Catalog generation.
- Metadata indexing.

**Phase 3 — Retrieval engine**
- Task descriptor.
- Candidate filtering.
- Relevance scoring.
- Dependency resolution.
- Selection explanations.

**Phase 4 — Context assembly**
- Token estimation.
- Whole-note loading.
- Token budget management.
- Context diagnostics.

**Phase 5 — Execution persistence**
- Task fingerprints.
- Memory versioning.
- Selection reuse.
- State invalidation.

**Phase 6 — MCP integration**
- Server setup.
- Tools.
- Optional resources.
- Stdio transport.
- OpenCode integration example.

**Phase 7 — Quality assurance**
- Unit tests.
- Integration tests.
- MCP protocol tests.
- End-to-end tests.
- Coverage verification.
- Documentation.

Do not implement the entire system as one large file or one monolithic service.

After each phase:

1. Run relevant tests.
2. Run TypeScript checks.
3. Run linting.
4. Fix regressions.
5. Review the implementation before continuing.

Keep changes focused and avoid unrelated refactoring.

## 14. Acceptance criteria

The implementation is complete when:

- The MCP server runs locally through stdio.
- Markdown files remain the canonical memory storage.
- Notes use validated YAML frontmatter.
- The catalog can be generated without loading complete note bodies.
- Tasks can be described through a typed descriptor.
- Candidate selection is deterministic.
- Relevance scores are explainable.
- Dependencies are resolved correctly.
- Complete Markdown notes are loaded without arbitrary chunking.
- Token budgets are respected without partial note injection.
- Execution selections can be reused and invalidated.
- The required MCP tools are available and functional.
- The implementation does not require an LLM or vector database.
- The architecture supports optional future reranking and alternative storage adapters.
- Security requirements are covered by tests.
- Domain and application coverage targets are met.
- Documentation and OpenCode configuration examples are provided.

## 15. Final architectural principles

Keep these principles in mind throughout implementation:

1. **Whole-note retrieval:** Never split memory notes into arbitrary retrieval chunks.
2. **Deterministic first:** Core selection must not depend on an LLM.
3. **Explainability:** Every selection and exclusion must have a reason.
4. **Token awareness:** Context is a limited resource and must be budgeted explicitly.
5. **Filesystem first:** Markdown is canonical; the catalog is derived.
6. **Separation of concerns:** Memory management is independent of MCP and OpenCode.
7. **Extensibility:** Optional intelligence must not complicate the deterministic core.
8. **Testability:** Domain logic must be independently testable.
9. **Minimalism:** Prefer a small, reliable implementation over unnecessary infrastructure.
10. **Preserve knowledge integrity:** Never silently truncate, rewrite or partially retrieve a selected note.

The goal is not to build another RAG system.

The goal is to build a lightweight, deterministic and extensible memory management subsystem that allows coding agents to consume precisely the development knowledge they need while minimizing unnecessary context usage.

Start by analyzing the repository and producing an implementation plan. Then implement the system incrementally, validating each phase before moving to the next.