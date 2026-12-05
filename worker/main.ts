// Orca plugin worker entry. The default export is activate(orca), called once on start.
//
// TODO: register commands (quote/run/balance/guard), panel handlers, agent events,
//       and guard hooks (agent.prompt.before / agent.tool.before / agent.launch.before).

export default async function activate(orca: any) {
  // orca.host.call(method, params, { signal })
  // orca.commands.register(id, handler)
  // orca.panels.handle(name, handler)
  // orca.events.on(event, handler)
  // orca.hooks.on(hook, (event, next) => ...)
  console.log("Monid worker started");
}

export async function deactivate() {
  // flush state (up to 2s)
}
