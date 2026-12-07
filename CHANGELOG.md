# monid-orca

## 0.1.1

### Patch Changes

- c0b6a40: Links and the manifest's repository point at the renamed `monid-orca-plugin` repository, and each release now sets the plugin version Orca reads from `orca-plugin.json`.

## 0.1.0

### Minor Changes

- First release, loadable as a development plugin with `orca plugin dev load`. Requires Orca 1.4.276 or later and the Monid CLI on the Orca host.
- Spend guard: an `agent.tool.before` hook refuses a paid `monid run` (CLI) or `monid_run` (MCP) call that has no confirmed quote, prices that exact run in the panel, and lets the agent's retry through once after you press Run. It fails closed, matches the quoted input exactly, and gives the confirmation back when the command failed before a run existed.
- Quotes: each card shows the endpoint, its health and typical run time, the estimated cost and what it is based on, with Run and Cancel. Per-terminal allowances of $0.01, $0.05 or $0.25 let runs that fit start without asking for 24 hours, capped at $5.
- Flow: describe a task and an agent Orca starts in your workspace plans it with free `monid discover` and `monid inspect` calls. The plan appears as a board of stages with a combined estimate; one press on Run confirms every step and hands the plan to that agent. Results land on the board as each run finishes, followed by a short brief. A correction with the same tools at no higher price carries on by itself, at most twice. Save a flow and lay it out again, as it was or for a new subject.
- Studio: write one prompt, pick two to four image or video models with their prices, and quote them as one comparison that an agent runs side by side.
- Find a tool: search the catalog, inspect an endpoint, edit its input, see a live estimate and turn it into a quote.
- Runs and balance: recent runs with status, cost and a Stop button, the balance in the panel and the status bar, and a Hide amounts setting for screen sharing.
- The hosted Monid MCP server (`https://mcp.monid.ai/v1`) is offered to the agents Orca launches.
- The interface follows Orca's theme: a balance card, cards whose edge shows their state, the price as the largest figure on each card, soft status badges and a solid Run button.
