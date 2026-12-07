# Monid for Orca

Every paid [Monid](https://monid.ai/tools) run your agents make in Orca waits for a price and your approval. Plan multi-step workflows on a board, compare image and video models side by side, and keep your balance in view. Requires Orca 1.4.276 or later.

<img src="assets/quotes.png" alt="The Monid panel in Orca: balance card, and quotes waiting for Run with their estimated cost" width="360" />

## Install

1. On the Orca host, install the Monid CLI and add an API key from the [Monid dashboard](https://app.monid.ai/access/api-keys), in your own terminal:

   ```sh
   npm install -g @monid-ai/cli
   monid keys add -k <your-api-key> -l main
   ```

2. Install the plugin and approve the access Orca lists. [Open in Orca](https://orca.dev/plugins/aniket-508.monid?catalog=community), or from a terminal:

   ```sh
   orca plugin install Aniket-508/monid-orca-plugin
   ```

   Orca installs the newest version tag and asks you to approve before anything runs. To work on a checkout instead, use `orca plugin dev load /path/to/monid-orca-plugin`.

3. Open **Monid** from the right sidebar.

If Orca can't find `monid`, set **Monid CLI path** in **Settings → Plugins → Monid**. To give agents the hosted Monid MCP server, turn it on under **Settings → MCP servers → From plugins**.

## Quotes and the spend guard

When an agent tries a paid `monid run` or `monid_run` without a confirmed quote, the plugin refuses the call and prices that exact run in the panel. Press **Run** and the agent's retry goes through, once, with exactly the quoted input. Under a quote you can let that terminal spend up to $0.01, $0.05 or $0.25 without asking for 24 hours.

Orca lets the guard refuse tool calls for Claude Code; other agents only report theirs. The guard fails closed: if the plugin's worker breaks, Orca refuses Claude Code's tool calls until you disable the plugin.

## Flow

Describe a task and press **Plan it**. Orca starts an agent (Claude Code by default; change it in the plugin's settings) in your focused workspace, which picks the tools with free catalog calls. The board shows each stage, its steps and prices, and the combined estimate. **Run** confirms every step once and hands the plan to that agent; results land on the board as runs finish. Save a flow to lay it out again, as it was or for a new subject.

## Studio

Write one prompt, pick two to four image or video models with their prices, and select **Get a quote**. **Run** has an agent run every take, shown side by side.

## Find a tool

Search by task or provider, open an endpoint, edit its input, and turn it into a quote an agent can run.

## Good to know

- Quotes are estimates, not spending caps. Approved runs charge your Monid workspace.
- Quotes, allowances and saved flows stay in Orca's plugin storage. Turn on **Hide amounts** before recording your screen.
- Panels load nothing from the network, so maps and generated media open in your browser.

## Development

```sh
npm install
orca plugin types .   # writes .orca/types
npm run typecheck
npm test              # orca plugin test ., offline
npm run check         # renders panel/panel.check.ts scenarios
orca plugin dev watch . --check
```

Add a changeset with `npx changeset` for user-visible changes; merging the release PR tags the version and publishes a GitHub release.

MIT, see [LICENSE](LICENSE). An independent integration, not affiliated with Orca, Stably or Monid; the Monid mark belongs to Monid.
