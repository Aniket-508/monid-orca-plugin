// The Monid sidebar panel: balance, quotes waiting for a press on Run, Flow, Studio, recent runs,
// and Find a tool. Every Monid call goes through the worker (plugin.request); the panel itself has
// no network.

import {
  Badge,
  atom,
  Button,
  Callout,
  Code,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  Link,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext,
} from "orca";

import type { Estimate, QuoteView, RunInput, RunSummary, ToolView } from "../shared/contracts";
import { FlowTab, StudioTab, refreshBoard } from "./boards";
import { attempt, busy, failure, message, overview, price, tab, usd } from "./state";
import { Figure, Health, Section, Tile, Title, Well, runStatus, type Tone } from "./ui";

const REFRESH_MS = 8_000;
const ALLOWANCES = [0.01, 0.05, 0.25];
const CURRENT_MS = 20 * 60_000; // the longest a confirmation stays usable (a plan step)

const quotes = atom<QuoteView[] | null>(null);
const preparing = atom(0);
const query = atom("monid.query", "");
const results = atom<ToolView[] | null>(null);
const tool = atom<ToolView | null>(null);
const draft = atom('{\n  "body": {}\n}');
const draftEstimate = atom<Estimate | null>(null);

async function refreshOverview(): Promise<void> {
  try {
    set(overview, await plugin.request("overview"));
  } catch (error) {
    set(failure, message(error));
  }
}

async function refreshQuotes(): Promise<void> {
  try {
    const answer = await plugin.request("quotes.list");
    set(quotes, answer.quotes);
    set(preparing, answer.preparing);
  } catch (error) {
    set(failure, message(error));
  }
}

async function decideQuote(id: string, state: "confirmed" | "dismissed"): Promise<void> {
  await attempt(state === "confirmed" ? "Confirming" : "Cancelling", () => plugin.request("quote.state", { id, state }));
  await refreshQuotes();
}

async function allow(id: string, limit: number): Promise<void> {
  await attempt("Saving allowance", () => plugin.request("quote.allowance", { id, limit }));
  await refreshQuotes();
}

async function quoteAgain(id: string): Promise<void> {
  await attempt("Pricing", () => plugin.request("quote.again", { id }));
  await refreshQuotes();
}

async function stopRun(runId: string): Promise<void> {
  await attempt("Stopping", () => plugin.request("run.stop", { runId }));
  await refreshOverview();
}

async function search(text: string): Promise<void> {
  set(query, text);
  set(tool, null);
  const answer = await attempt("Searching", () => plugin.request("discover", { query: text }));
  if (answer) set(results, answer.results);
}

async function pick(item: ToolView): Promise<void> {
  if (!item.provider || !item.endpoint) return;
  const provider = item.provider;
  const endpoint = item.endpoint;
  const answer = await attempt("Inspecting", () => plugin.request("inspect", { provider, endpoint }));
  if (!answer) return;
  set(tool, answer.tool);
  set(draftEstimate, answer.tool.estimate);
}

function parseDraft(): RunInput | null {
  try {
    const value = JSON.parse(read(draft));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as RunInput;
  } catch {
    // fall through
  }
  set(failure, 'The input must be a JSON object such as { "body": { ... } }.');
  return null;
}

async function estimateDraft(): Promise<void> {
  const selected = read(tool);
  const input = parseDraft();
  if (!selected?.provider || !selected.endpoint || !input) return;
  const { provider, endpoint } = selected;
  const answer = await attempt("Estimating", () => plugin.request("estimate", { provider, endpoint, input }));
  if (answer) set(draftEstimate, answer.estimate);
}

async function quoteDraft(): Promise<void> {
  const selected = read(tool);
  const input = parseDraft();
  if (!selected?.provider || !selected.endpoint || !input) return;
  const { provider, endpoint } = selected;
  const answer = await attempt("Pricing", () => plugin.request("quote.create", { provider, endpoint, input }));
  if (!answer) return;
  await refreshQuotes();
  set(tab, "quotes");
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on("quotes.changed", () => {
      void refreshQuotes();
      void refreshBoard("flow");
      void refreshBoard("studio");
    }),
  );
  ctx.subscriptions.push(plugin.on("board.changed", ({ board }) => void refreshBoard(board)));
  void refreshOverview();
  void refreshQuotes();
  void refreshBoard("flow");
  void refreshBoard("studio");
  const timer = setInterval(() => {
    if (!read(ctx.visible)) return;
    void refreshOverview();
    void refreshQuotes();
    // A running board's steps change as runs land; the worker only posts when the board itself does.
    void refreshBoard("flow", true);
    void refreshBoard("studio", true);
  }, REFRESH_MS);
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) });
}


function quoteState(quote: QuoteView): { label: string; tone: Tone } {
  if (quote.run?.status) return runStatus(quote.run.status);
  if (quote.expired) return { label: "Expired", tone: "neutral" };
  if (quote.state === "open") return { label: "Waiting for Run", tone: "warning" };
  if (quote.state === "dismissed") return { label: "Cancelled", tone: "neutral" };
  return { label: quote.usedAt ? "Started" : "Confirmed", tone: "success" };
}

/** Quotes still worth a look: waiting for Run, or confirmed and not yet finished. */
function isCurrent(quote: QuoteView): boolean {
  if (quote.state === "open") return !quote.expired;
  if (quote.state !== "confirmed") return false;
  if (quote.run) return !["COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"].includes(String(quote.run.status));
  // A confirmation that never led to a run stops being current once it can no longer be used.
  return Date.now() - (quote.usedAt ?? quote.decidedAt ?? quote.createdAt) < CURRENT_MS;
}

function QuoteCard({ quote }: { quote: QuoteView }) {
  const usable = quote.state === "open" && !quote.expired;
  const state = quoteState(quote);
  return (
    <Tile tone={usable ? "warning" : state.tone === "danger" ? "danger" : undefined}>
      <Title name={quote.label || quote.providerName} provider={quote.label ? quote.providerName : undefined} endpoint={quote.endpoint} end={<Badge tone={state.tone}>{state.label}</Badge>} />
      {quote.description ? (
        <Text muted size="sm">
          {quote.description}
        </Text>
      ) : null}
      <Health metrics={quote.metrics} />
      <Well>
        <Row justify="between" align="center" gap="sm" wrap>
          <Figure label={quote.estimate.exact ? "Cost" : "Estimated cost"} value={price(quote.estimate)} note={quote.estimate.basis} />
          {usable ? (
            <Row gap="xs">
              <Button size="sm" variant="ghost" onPress={() => decideQuote(quote.id, "dismissed")}>
                Cancel
              </Button>
              <Button size="sm" variant="solid" tone="accent" icon="play" onPress={() => decideQuote(quote.id, "confirmed")}>
                Run
              </Button>
            </Row>
          ) : quote.state === "dismissed" || quote.expired ? (
            <Button size="sm" variant="outline" icon="refresh" onPress={() => quoteAgain(quote.id)}>
              Quote again
            </Button>
          ) : null}
        </Row>
      </Well>
      {usable && quote.canAllow ? (
        <Collapsible title={quote.allowance ? `Allowance: ${usd(quote.allowance.remaining)} left` : "Skip asking in this terminal"}>
          <Stack gap="xs">
            <Text muted size="xs">
              Runs that fit under this amount start without asking, for 24 hours.
            </Text>
            <Row gap="xs" wrap>
              {ALLOWANCES.map((limit) => (
                <Button size="xs" variant="outline" onPress={() => allow(quote.id, limit)}>
                  {`$${limit}`}
                </Button>
              ))}
              {quote.allowance ? (
                <Button size="xs" variant="ghost" onPress={() => allow(quote.id, 0)}>
                  Clear
                </Button>
              ) : null}
            </Row>
          </Stack>
        </Collapsible>
      ) : null}
      <Collapsible title="Input">
        <CodeView code={JSON.stringify(quote.input, null, 2)} language="json" wrap maxHeight="sm" />
      </Collapsible>
      <Text muted size="xs">
        {quote.sessionId ? "From an agent terminal" : "From this panel"} · <RelativeTime at={quote.createdAt} />
        {quote.run?.cost?.value != null ? ` · charged ${usd(quote.run.cost.value)}` : ""}
      </Text>
    </Tile>
  );
}

function QuotesTab() {
  const list = read(quotes);
  const waiting = read(preparing);
  if (list === null) return <Spinner label="Loading quotes" />;
  const current = list.filter(isCurrent);
  const earlier = list.filter((q) => !isCurrent(q));
  return (
    <Stack gap="md">
      {waiting ? <Spinner label={`Pricing ${waiting} run${waiting === 1 ? "" : "s"} for an agent`} /> : null}
      {current.length ? (
        current.map((quote) => <QuoteCard quote={quote} />)
      ) : (
        <EmptyState
          icon="zap"
          title="Nothing waiting"
          description="When an agent tries a paid Monid run, the spend guard stops it and prices it here."
        />
      )}
      {earlier.length ? (
        <Collapsible title={`Earlier (${earlier.length})`}>
          <List label="Earlier quotes">
            {earlier.map((quote) => (
              <ListItem
                title={`${quote.label || quote.providerName} ${quote.endpoint}`}
                description={`${quoteState(quote).label} · ${price(quote.estimate)}`}
              />
            ))}
          </List>
        </Collapsible>
      ) : null}
    </Stack>
  );
}

function RunRow({ run }: { run: RunSummary }) {
  const created = run.createdAt ? Date.parse(run.createdAt) : NaN;
  const status = runStatus(run.status);
  return (
    <Tile tone={status.tone === "danger" ? "danger" : undefined}>
      <Title name={run.providerName ?? run.provider ?? "Unknown"} endpoint={run.endpoint} end={<Badge tone={status.tone}>{status.label}</Badge>} />
      <Row justify="between" align="center">
        <Text muted size="xs">
          {usd(run.cost?.value)}
          {Number.isNaN(created) ? "" : " · "}
          {Number.isNaN(created) ? "" : <RelativeTime at={created} />}
        </Text>
        {run.stoppable && run.runId ? (
          <Button size="xs" variant="outline" icon="stop" onPress={() => stopRun(run.runId!)}>
            Stop
          </Button>
        ) : null}
      </Row>
    </Tile>
  );
}

function RunsTab() {
  const data = read(overview);
  if (!data) return <Spinner label="Loading runs" />;
  if (!data.runs.length) return <EmptyState icon="activity" title="No runs yet" description="Runs from this Monid workspace show up here." />;
  return (
    <Stack gap="sm">
      <Section title="Recent runs" detail="From this Monid workspace, newest first." />
      {data.runs.map((run) => (
        <RunRow run={run} />
      ))}
    </Stack>
  );
}

function FindTab() {
  const found = read(results);
  const selected = read(tool);
  const est = read(draftEstimate);
  if (selected) {
    return (
      <Stack gap="md">
        <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(tool, null)}>
          Back to results
        </Button>
        <Tile>
          <Title name={selected.providerName ?? selected.provider ?? "Unknown"} endpoint={selected.endpoint} />
          {selected.description ? (
            <Text muted size="sm">
              {selected.description}
            </Text>
          ) : null}
          <Health metrics={selected.metrics} />
          <Well>
            <Figure label="Estimated cost" value={est ? price(est) : price(selected.estimate)} note={(est ?? selected.estimate).basis} />
          </Well>
          <Textarea label="Input" rows={6} value={read(draft)} onChange={(value) => set(draft, value)} />
          <Row gap="xs" wrap>
            <Button size="sm" variant="solid" tone="accent" onPress={quoteDraft}>
              Get a quote
            </Button>
            <Button size="sm" variant="outline" onPress={estimateDraft}>
              Estimate
            </Button>
            {selected.docUrl ? <Link href={selected.docUrl}>Docs</Link> : null}
          </Row>
          <Text muted size="xs">
            Quoting is free. After you press Run on the quote, ask an agent to run it with exactly this input.
          </Text>
        </Tile>
      </Stack>
    );
  }
  return (
    <Stack gap="md">
      <Section title="Find a tool" detail="Search by task or provider. Inspecting and quoting are free." />
      <Input label="Search" labelHidden type="search" placeholder="Extract a web page" defaultValue={read(query)} onSubmit={search} />
      {found === null ? null : found.length ? (
        <List label={`${found.length} endpoints`}>
          {found.map((item) => (
            <ListItem
              title={`${item.providerName ?? item.provider} ${item.endpoint}`}
              description={`${price(item.estimate)} · ${item.estimate.basis}`}
              onPress={() => pick(item)}
            />
          ))}
        </List>
      ) : (
        <EmptyState icon="search" title="Nothing found" description="Try a shorter task or a provider name." />
      )}
    </Stack>
  );
}

export default function Panel() {
  const data = read(overview);
  const error = read(failure);
  const working = read(busy);
  const openCount = (read(quotes) ?? []).filter((q) => q.state === "open" && !q.expired).length;
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={1}>Monid</Heading>
        <IconButton
          icon="refresh"
          label="Refresh"
          variant="ghost"
          size="sm"
          onPress={() => {
            void refreshOverview();
            void refreshQuotes();
          }}
        />
      </Row>
      {data?.wallet ? (
        <Well tone={(data.wallet.balance ?? 0) < 1 ? "warning" : undefined}>
          <Row justify="between" align="center" gap="sm">
            <Figure label="Balance" value={usd(data.wallet.balance)} note={data.wallet.held ? `${usd(data.wallet.held)} held` : "Prepaid, pay per call"} />
            <Stack gap="xs" align="end">
              {openCount ? <Badge tone="warning">{`${openCount} waiting for Run`}</Badge> : <Badge tone="success">Nothing waiting</Badge>}
              <Text muted size="xs">
                {`${data.runs.length} recent runs`}
              </Text>
            </Stack>
          </Row>
        </Well>
      ) : null}
      {data?.error?.code === "CLI_MISSING" ? (
        <Callout tone="warning" title="Install the Monid CLI" icon="warning">
          <Stack gap="xs">
            <Text size="sm">The panel reads balance, runs and prices through the monid CLI. In your own terminal:</Text>
            <Code block>{"npm install -g @monid-ai/cli\nmonid keys add -k <your-api-key> -l main"}</Code>
            <Text size="sm">
              Create a key at <Link href="https://app.monid.ai/access/api-keys">app.monid.ai/access/api-keys</Link>. Never paste it into an agent chat.
              If monid is installed somewhere unusual, set its path in Settings → Plugins → Monid.
            </Text>
          </Stack>
        </Callout>
      ) : data?.error ? (
        <Callout tone="danger" title="Monid did not answer">
          <Text size="sm">{data.error.message}</Text>
        </Callout>
      ) : null}
      {error ? (
        <Callout tone="danger" title="That did not work">
          <Text size="sm">{error}</Text>
        </Callout>
      ) : null}
      {working ? <Spinner label={working} /> : null}
      <Tabs label="Monid" value={read(tab)} onChange={(value) => set(tab, value)}>
        <Tab value="quotes" label="Quotes">
          <QuotesTab />
        </Tab>
        <Tab value="flow" label="Flow">
          <FlowTab />
        </Tab>
        <Tab value="studio" label="Studio">
          <StudioTab />
        </Tab>
        <Tab value="find" label="Tools">
          <FindTab />
        </Tab>
        <Tab value="runs" label="Runs">
          <RunsTab />
        </Tab>
      </Tabs>
    </Stack>
  );
}
