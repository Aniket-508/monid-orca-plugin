// Monid panel entry. Renders the Flow/quote/balance UI and talks to the worker.
// The panel frame's network is closed: every Monid API call goes through the worker
// via window.orca.host.call / orca.plugin.request.

declare global {
  interface Window {
    orca?: any;
  }
}

export {};

console.log("Monid panel loaded");

// TODO: render the balance header, quote list, and guard controls.
