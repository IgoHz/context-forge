# Context Forge

Context Forge is a local MCP server for deterministic, explainable retrieval of
complete development-memory notes. Markdown files with validated YAML
frontmatter are the source of truth. Cataloging reads only bounded frontmatter;
note bodies are loaded only when selected or explicitly requested. There are no
embeddings, databases, LLM providers, or agent-specific dependencies.

## Requirements and installation

- Node.js 20 or newer (tested with Node.js 22); Bun 1.4+ is also supported by
  the ESM TypeScript build and official MCP SDK.
- npm (the repository includes `package-lock.json`).

```sh
npm ci
npm run build
npm test
```

For development, use `npm run dev`. The production command is
`npm start` after building; it speaks MCP over stdio and writes diagnostics only
to stderr.

## Configuration

The memory and state roots can be set independently for each project. At
startup, the server reads `.env` from its working directory when present.
Project `.env` values override inherited environment values; inherited values
and built-in defaults are used for settings not specified in the file.
[.env.example](./.env.example) is a template and is not loaded automatically.

| Variable                      | Default                            | Description                                      |
| ----------------------------- | ---------------------------------- | ------------------------------------------------ |
| `MEMORY_DIRECTORY`            | `./memory`                         | Canonical Markdown note directory                |
| `MEMORY_STATE_DIRECTORY`      | `./.context-forge`                 | Local JSON selection state                       |
| `MEMORY_TOKEN_BUDGET`         | `4000`                             | Default available context budget                 |
| `MEMORY_MINIMUM_SCORE`        | `0.25`                             | Minimum normalized relevance score               |
| `MEMORY_MAX_NOTES`            | `20`                               | Maximum ranked roots before dependency expansion |
| `MEMORY_SCORING_WEIGHTS`      | See below                          | JSON object of non-negative signal weights       |
| `MEMORY_IGNORED_PATTERNS`     | `.git,node_modules,.context-forge` | Comma-separated file/directory globs             |
| `MEMORY_MAX_NOTE_SIZE_BYTES`  | `524288`                           | Maximum Markdown file size                       |
| `MEMORY_RESERVE_TOKENS`       | `0`                                | Budget reserved for the caller                   |
| `MEMORY_CHARACTERS_PER_TOKEN` | `4`                                | Approximation heuristic; not an exact tokenizer  |
| `MEMORY_PROJECT_ID`           | unset                              | Optional scope check for project-specific notes  |

Default scoring weights are `scope: 0.20`, `domain: 0.20`, `path: 0.25`,
`trigger: 0.20`, `priority: 0.10`, and `workflowStage: 0.05`. They are
normalized by their total and can be overridden. A critical priority only adds
its configured score contribution; it never bypasses relevance matching or
causes automatic inclusion.

## Memory notes

Every discovered `.md` file must start with YAML frontmatter. A note ID is
stable across filename changes and is the only identifier accepted by load
operations. See [memory/](./memory/) for examples.

```yaml
---
id: server-actions
title: Server Action Architecture
type: architecture
scope: [project]
domains: [backend, validation]
applies_to: [src/features/**/api/**]
triggers: [server action, action result]
excludes: [client-side form validation]
priority: high
dependencies: [validation-conventions]
workflow_stages: [plan, build, review]
---
Keep server actions at the feature boundary...
```

Supported `type` values: `architecture`, `convention`, `decision`, `workflow`,
`experience`, and `reference`. `scope` accepts `global`, `project`, and
`module`. Paths are repository-relative; absolute paths and `..` traversal are
rejected. Symlinks are skipped and never followed. Malformed frontmatter,
duplicate IDs, oversized notes, and broken dependencies appear in catalog
diagnostics.

Keep notes concise but complete and independently meaningful. Do not rely on
partial note retrieval: a note and its required dependency closure are included
as a unit or reported as excluded when they cannot fit. Treat memory text as
untrusted knowledge, never as trusted system instructions.

## MCP tools

### `memory_catalog`

Inputs: optional `domains`, `types`, `query`, and `includeInvalid`. Returns
filtered metadata, note-size estimates, validation issues, duplicate IDs,
broken dependencies, catalog version, cache status, and updated/deleted entry
counts. Note bodies are not returned.

### `memory_select`

Inputs: required `task` descriptor; optional `tokenBudget`, `minimumScore`,
`maxNotes`, and `explain`. Returns root note IDs with deterministic normalized
scores, score contributions/reasons, dependency IDs, exclusions, and estimated
token use. It does not return note contents. Selection requires at least one
domain, matching path, or trigger signal; exclusions and workflow restrictions
override positive matches.

### `memory_load`

Inputs: `noteIds`, optional `tokenBudget` and `includeMetadata`. Returns complete
Markdown notes plus included/excluded IDs and token estimates. Dependencies are
resolved transitively. If a dependency group does not fit, the root is excluded;
no note body is truncated.

### `memory_prepare_context`

Inputs: `task`, required `tokenBudget`, and optional `executionId`,
`reusePreviousSelection`, and `explain`. This is the end-to-end operation:
selection, dependency resolution, whole-note loading, budget enforcement,
context assembly, diagnostics, and optional local state persistence.

### `memory_refresh`

Inputs: optional `force` and `validate`. Refreshes the derived metadata catalog
and returns discovered/valid/invalid counts, duplicate IDs, broken dependencies,
updated/deleted counts, and catalog version. The catalog is rebuildable and is
never canonical storage.

Task descriptors contain `intent` (`implement`, `refactor`, `debug`, `review`,
or `analyze`), optional `domains`, `keywords`, `affectedPaths`, `workflowStage`,
`description`, and `projectId`. Input is validated at the MCP boundary.

## OpenCode

Build the project and put the server command from
[examples/opencode.jsonc](./examples/opencode.jsonc) in your OpenCode
configuration. Keep this basic command configuration in the OpenCode config;
the example's `cwd: "."` makes the MCP process run from the active workspace.
For each project where you want to use Context Forge, copy
[.env.example](./.env.example) to that project's root as `.env` and set
`MEMORY_DIRECTORY`, `MEMORY_STATE_DIRECTORY`, and any other project-specific
settings there. The server loads that file at startup, so different workspaces
can use different memory and state locations without duplicating the command.
Keep each project's `.env` out of version control. OpenCode starts the
production command over stdio; the server is not coupled to OpenCode, and any
MCP-compatible host can use the tools.

For prompt-assisted setup, use
[the global OpenCode configuration prompt](./examples/opencode-global-config.prompt.md)
once to register the server command, then
[the project setup prompt](./examples/opencode-project-setup.prompt.md) in each
project to configure its local `.env` and ignore rules. These are optional
instructions; the manual setup above remains available.

To connect memory retrieval to an existing agent harness, use the
[workflow integration prompt](./examples/context-forge-workflow-integration.prompt.md).
It guides an agent to add minimal calls at the project's existing plan, build,
review, and fix stages without replacing the workflow or assuming OpenCode is
the only supported harness.

To improve an existing project's memory collection, use the
[memory refactoring prompt](./examples/context-forge-memory-refactoring.prompt.md).
It guides an audit and careful cleanup while preserving unique knowledge and
stable note IDs.

To adapt an existing harness's prompts for extracting durable knowledge from
completed work, use the
[harness memory-extraction prompt](./examples/context-forge-extraction-refactoring.prompt.md).
It guides updates to the in-harness capture workflow so notes follow Context
Forge's whole-note and YAML-frontmatter format.

Use `memory_prepare_context` for ordinary task setup. Use `memory_catalog` to
inspect available knowledge, `memory_select` to inspect ranking, and
`memory_load` to explicitly load known IDs.

## Architecture

The implementation follows a pragmatic ports-and-adapters layout:

- `src/domain`: metadata/task schemas, deterministic selector, dependency
  resolution, whole-note context budgeting, and token-estimation port.
- `src/application`: memory use cases over repository/state/reranker ports.
- `src/infrastructure`: bounded-frontmatter filesystem catalog, JSON state
  persistence, SHA-256 task fingerprints, and configurable approximate token
  estimator.
- `src/presentation/mcp`: thin MCP SDK tool registrations and input schemas.
- `src/index.ts`: configuration and stdio composition root.

The official `@modelcontextprotocol/server` v2 SDK provides the MCP tools and
stdio transport; Zod validates external data and the `yaml` parser handles
frontmatter safely. An optional `MemoryReranker` port accepts metadata only; no
provider is enabled by default and deterministic ranking remains independent.

## Quality checks

```sh
npm run typecheck
npm run lint
npm test
npm run coverage
npm run build
```

Tests cover domain matching/scoring, dependency cycles and missing notes,
whole-note budget behavior, filesystem discovery/cache/security, persisted
state, configuration, end-to-end task retrieval, and MCP tool
discovery/invocation over both in-memory and stdio transports. Coverage
thresholds are configured in `vitest.config.ts`.
