# Prompt: Configure Context Forge for this project

Use this prompt once in each project where Context Forge should be available.
It assumes the global OpenCode MCP entry is already configured.

```text
Configure this project to use the globally registered Context Forge MCP
server. Do not edit OpenCode's global config or any other project's files.

1. Confirm the global `context-forge` server uses `cwd: "."`. This is needed
   for the server to find this project's `.env`. If it does not, explain the
   issue and ask before changing the OpenCode config.
2. Find the Context Forge checkout from the configured server command, then
   use its `.env.example` as the project settings template.
3. Create or update this project's root `.env`:
   - Preserve existing entries and comments.
   - Set `MEMORY_DIRECTORY=./.ai-memory` unless I specify another path.
   - Set `MEMORY_STATE_DIRECTORY=./.context-forge`.
   - Add any other Context Forge settings only if I request them.
   - If these variables already exist with different values, show me the
     proposed changes and ask before replacing them.
4. Ensure `.env` and `.context-forge/` are ignored by this project's
   `.gitignore`, adding only missing entries. Do not ignore `.ai-memory/`;
   memory notes are project knowledge and should remain under the project's
   version-control policy.
5. Create the configured memory directory if it does not exist. Do not create
   example notes, modify existing notes, stage files, or commit changes.
6. Summarize the paths configured and how to verify the server with OpenCode.

Do not display the full contents of `.env` or other unrelated configuration.
```
