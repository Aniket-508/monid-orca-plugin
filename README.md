# monid-orca

Monid plugin for [Orca](https://orca.dev) — quotes, spend guard, and model comparison for coding agents.

**Status:** scaffolding. Manifest + directory structure only; functional contributions land in later phases.

## Layout

```
orca-plugin.json       plugin manifest
worker/main.ts         trusted worker entry (commands, events, hooks, Monid client)
panel/index.html       right-sidebar HTML panel
panel/app.ts           panel logic (talks to worker via window.orca.host.call)
shared/                contracts shared by panel and worker
lib/monid/             vendored Monid core (client, auth, quotes, guard, meter)
assets/                icon + screenshots
```

## Dev

```bash
orca plugin create      # or work from this folder directly
orca plugin dev <path>
orca plugin check <path>
orca plugin shot <plugin-key>   # screenshot the panel
```

## Roadmap

1. Panel UI (balance, quote list) + worker + status bar
2. Quote create/approve + run launch (`agent.launch` / `workspace.create`)
3. MCP injection (`contributes.mcpServers`)
4. Spend guard via hooks (`agent.prompt.before`, `agent.tool.before`, fail-closed)
5. Studio comparison + custom editor + catalog listing
