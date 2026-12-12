# Prompt: Configure Context Forge in OpenCode

Use this prompt once per machine to register the Context Forge MCP server in
OpenCode's global configuration.

```text
Configure Context Forge as a local MCP server in my global OpenCode
configuration.

1. Find the Context Forge checkout that contains examples/opencode.jsonc and
   determine its absolute path. Build it with `npm run build` if
   `dist/index.js` does not exist. Do not install dependencies without asking
   first.
2. Locate OpenCode's global configuration file using the documented location
   for this operating system. Do not edit a project's OpenCode configuration.
3. Merge only the `mcp.servers.context-forge` entry into the existing config.
   Preserve all other settings, comments, and MCP servers. If an entry already
   exists, update it rather than creating a duplicate.
4. Configure it as a local stdio server with:
   - `command`: `["node", "<absolute Context Forge checkout>/dist/index.js"]`
   - `cwd`: `"."`
   - no `environment` values

The MCP process must run from the active workspace so Context Forge can load
that project's `.env`. Do not put project-specific memory or state paths in the
global OpenCode config. Each project will provide those in its own `.env`.

Before editing, show me the target config path and the proposed MCP entry. After
editing, validate the config syntax and report the change. Do not print or
modify unrelated configuration values.
```
