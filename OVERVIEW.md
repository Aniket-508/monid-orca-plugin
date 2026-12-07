Monid for Orca puts a price and your approval in front of every paid Monid run an agent makes in Orca. It is an independent integration, not affiliated with Monid or Orca.

When an agent tries a paid run without a confirmed quote, the plugin stops it and prices that exact run in the **Monid** panel. Press **Run** and the agent's retry goes through, once. In **Flow**, describe a task and an agent plans it with free catalog calls; the board shows each step, how steps feed each other, and the combined estimate before you press **Run**. **Studio** quotes one prompt on two to four image or video models as one comparison. **Find a tool** searches the catalog and turns an input into a quote.

## Setup

Requires Orca 1.4.276 or later with plugins turned on, and the Monid CLI on the Orca host with a workspace API key added in your own terminal (`monid keys add`). The panel never asks for the key, and the plugin does not install the CLI. Flow and Studio start the agent chosen in the plugin's settings (Claude Code by default) in your focused workspace; it must be signed in. See the [setup guide](https://github.com/Aniket-508/monid-orca-plugin#install).

## Data and charges

- Catalog searches, endpoint inspections and quotes are free and go to Monid through the CLI. Flow planning sends your task to the model provider of the agent Orca starts; your provider's usual charges may apply.
- Approved runs charge your Monid workspace and send their inputs to Monid and the tool providers. A Flow can send values from one step's results to another provider when the approved plan shows that step depends on it. Quotes are estimates, not spending caps.
- The spend guard can refuse tool calls for Claude Code only; Orca lets other agents report their tool calls but not refuse them. It is a guard against skipped quotes, not a sandbox.
- Quotes, allowances and saved flows stay in Orca's plugin storage on your machine. Flow hand-off files live in a folder under the system temp directory. The plugin has no server of its own and sends no telemetry.
