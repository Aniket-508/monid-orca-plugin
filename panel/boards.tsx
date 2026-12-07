// Flow and Studio: a plan laid out as a board of steps, confirmed with one press on Run, run by an
// agent Orca starts, with each step's results drawn as they land.

import {
  atom,
  Badge,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  EmptyState,
  Grid,
  Heading,
  Input,
  KeyValue,
  Link,
  List,
  ListItem,
  Markdown,
  plugin,
  Progress,
  RadioGroup,
  Separator,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Table,
  Text,
  Textarea,
  update,
} from "orca";

import type { BoardName, BoardState, Flow, PlanView, QuoteView, ResultItem, RunResult, StudioKind, StudioOption } from "../shared/contracts";
import { attempt, message, overview, price, tab, usd } from "./state";
import { Figure, Health, Section, Tile, Title, Well, runStatus, type Tone } from "./ui";

const IDEAS = [
  "Find the best ramen in Kyoto, read what people say about it, and make the invite for Saturday night",
  "The best specialty coffee shops in Lisbon, what people say about the top one, and a poster for a Sunday coffee crawl",
  "Three takes on a poster for a Saturday coffee cart",
];
const ITEMS_SHOWN = 6;
const LIVE: Record<string, true> = { planning: true, running: true };
const TERMINAL: Record<string, true> = { COMPLETED: true, FAILED: true, BLOCKED: true, STOPPED: true, TIMED_OUT: true };

const boards = atom<Record<BoardName, BoardState | null>>({ flow: null, studio: null });
const flowAsk = atom("monid.flow.ask", "");
const reuseSubject = atom("");
const studioKind = atom<StudioKind>("monid.studio.kind", "image");
const studioPrompt = atom("monid.studio.prompt", "");
const studioOptions = atom<Record<StudioKind, StudioOption[] | null>>({ image: null, video: null });
const studioPicked = atom<string[]>([]);
const studioError = atom<string | null>(null);
const resultCache = atom<Record<string, RunResult | "loading" | "failed">>({});

/** Refresh one board from the worker; with `onlyLive`, only while it plans or runs. */
export async function refreshBoard(board: BoardName, onlyLive = false): Promise<void> {
  const current = read(boards)[board];
  if (onlyLive && !(current?.flow && LIVE[current.flow.phase])) return;
  try {
    const state = await plugin.request("board.state", { board });
    update(boards, (all) => ({ ...all, [board]: state }));
  } catch {
    // The header shows Monid's own errors; a board keeps its last state.
  }
}

async function act(label: string, board: BoardName, work: () => Promise<BoardState>): Promise<void> {
  const state = await attempt(label, work);
  if (state) update(boards, (all) => ({ ...all, [board]: state }));
}

async function loadResult(runId: string): Promise<void> {
  if (read(resultCache)[runId]) return;
  update(resultCache, (all) => ({ ...all, [runId]: "loading" as const }));
  try {
    const { result } = await plugin.request("run.result", { runId });
    update(resultCache, (all) => ({ ...all, [runId]: result }));
  } catch {
    update(resultCache, (all) => ({ ...all, [runId]: "failed" as const }));
  }
}

function osm(item: ResultItem): string {
  return `https://www.openstreetmap.org/?mlat=${item.lat}&mlon=${item.lng}#map=17/${item.lat}/${item.lng}`;
}

function ItemRow({ item }: { item: ResultItem }) {
  const facts = [
    item.subtitle,
    item.author ? `@${item.author}` : undefined,
    item.rating !== undefined ? `★ ${item.rating}${item.reviews !== undefined ? ` (${item.reviews})` : ""}` : undefined,
    item.price,
    item.likes !== undefined ? `${item.likes} likes` : undefined,
    item.date,
    item.closed ? "closed" : undefined,
  ].filter(Boolean);
  return (
    <Stack gap="none">
      <Text size="sm" weight="medium">
        {item.title ?? item.text?.slice(0, 80) ?? "Untitled"}
      </Text>
      {facts.length ? (
        <Text muted size="xs">
          {facts.join(" · ")}
        </Text>
      ) : null}
      {item.title && item.text ? <Text size="xs">{item.text}</Text> : null}
      <Row gap="sm">
        {item.url ? <Link href={item.url}>Open</Link> : null}
        {item.lat !== undefined ? <Link href={osm(item)}>Map</Link> : null}
        {item.image ? <Link href={item.image}>Picture</Link> : null}
      </Row>
    </Stack>
  );
}

/** A finished run's output, drawn by kind. Pictures and video open in the browser: panels load
 *  nothing from the network. */
function RunOutput({ runId }: { runId: string }) {
  const entry = read(resultCache)[runId];
  if (!entry) {
    // State changes are refused while rendering: load once this render is done.
    setTimeout(() => void loadResult(runId));
    return <Spinner label="Loading results" />;
  }
  if (entry === "loading") return <Spinner label="Loading results" />;
  if (entry === "failed") return <Text muted size="xs">Could not load this run's results.</Text>;
  const view = entry.view;
  if (!view) return <Text muted size="xs">{`${entry.status ?? "Finished"}${entry.cost !== null ? ` · ${usd(entry.cost)}` : ""}`}</Text>;
  if (view.kind === "media") {
    return (
      <Row gap="sm" wrap>
        {view.media.map((m, index) => (
          <Link href={m.url}>{`${m.video ? "Video" : "Image"} ${index + 1} ↗`}</Link>
        ))}
      </Row>
    );
  }
  if (view.kind === "facts") return <KeyValue items={view.facts.slice(0, 12).map(([label, value]) => ({ label, value }))} />;
  if (view.kind === "table") {
    const columns = view.columns.map((label, index) => ({ key: `c${index}`, label }));
    const rows = view.rows.map((cells, index) => ({ key: String(index), cells: Object.fromEntries(cells.map((cell, i) => [`c${i}`, cell])) }));
    return <Table label="Results" columns={columns} rows={rows} maxHeight="sm" />;
  }
  const more = view.total - Math.min(view.items.length, ITEMS_SHOWN);
  return (
    <Stack gap="sm">
      {view.items.slice(0, ITEMS_SHOWN).map((item) => (
        <ItemRow item={item} />
      ))}
      {more > 0 ? <Text muted size="xs">{`and ${more} more`}</Text> : null}
    </Stack>
  );
}

function stepStatus(quote: QuoteView): { label: string; tone: Tone } {
  const status = quote.run?.status;
  if (status && TERMINAL[status]) return runStatus(status);
  if (status) return { label: "Running", tone: "neutral" };
  if (quote.state === "dismissed") return { label: "Cancelled", tone: "neutral" };
  if (quote.state === "confirmed") return { label: quote.usedAt ? "Starting" : "Queued", tone: "neutral" };
  return quote.expired ? { label: "Expired", tone: "neutral" } : { label: "Waiting for Run", tone: "warning" };
}

function StepCard({ quote, index }: { quote: QuoteView; index: number }) {
  const status = stepStatus(quote);
  return (
    <Tile tone={status.tone === "danger" ? "danger" : status.tone === "success" ? "success" : undefined}>
      <Title name={quote.label || `Step ${index + 1}`} provider={quote.providerName} endpoint={quote.endpoint} end={<Text weight="semibold">{price(quote.estimate)}</Text>} />
      <Row gap="xs" align="center" wrap>
        <Badge tone={status.tone}>{status.label}</Badge>
        <Health metrics={quote.metrics} />
      </Row>
      {quote.run?.status === "COMPLETED" && quote.run.runId ? (
        <Collapsible title="Result" defaultOpen>
          <RunOutput runId={quote.run.runId} />
        </Collapsible>
      ) : null}
    </Tile>
  );
}

/** Steps grouped into stages: steps that wait on nothing run together, each chained step after the
 *  one it needs. */
function stages(quotes: QuoteView[], layout: PlanView["layout"]): QuoteView[][] {
  if (layout === "compare") return [quotes];
  const rows: QuoteView[][] = [];
  for (const quote of quotes) {
    if (quote.inputPending || !rows.length) rows.push([quote]);
    else if (rows[rows.length - 1].every((q) => !q.inputPending)) rows[rows.length - 1].push(quote);
    else rows.push([quote]);
  }
  return rows;
}

const PHASE: Record<Flow["phase"], { label: string; tone: Tone }> = {
  idle: { label: "Idle", tone: "neutral" },
  planning: { label: "Planning", tone: "neutral" },
  ready: { label: "Waiting for Run", tone: "warning" },
  running: { label: "Running", tone: "neutral" },
  done: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  stalled: { label: "Stopped", tone: "warning" },
};

function BoardView({ board, flow, plan }: { board: BoardName; flow: Flow; plan: PlanView | null }) {
  const total = plan?.total;
  const totalText = !total
    ? "–"
    : read(overview)?.hideAmounts
      ? "••••"
      : total.max !== null
        ? total.max === 0
          ? "Free"
          : total.exact
            ? usd(total.max)
            : `up to ${usd(total.max)}`
        : total.min !== null
          ? `from ${usd(total.min)}`
          : "Billed on use";
  const finished = plan ? plan.quotes.filter((q) => q.run && TERMINAL[String(q.run.status)]).length : 0;
  const phase = PHASE[flow.phase];
  const rows = plan ? stages(plan.quotes, plan.layout) : [];
  return (
    <Stack gap="md">
      <Tile tone={flow.phase === "ready" ? "warning" : flow.phase === "done" ? "success" : flow.phase === "failed" ? "danger" : undefined}>
        <Row justify="between" align="start" gap="sm">
          <Heading level={2}>{plan?.title || flow.ask}</Heading>
          <Badge tone={phase.tone}>{phase.label}</Badge>
        </Row>
        {plan?.title && plan.title !== flow.ask ? (
          <Text muted size="sm">
            {flow.ask}
          </Text>
        ) : null}
        {plan ? <Progress label={`${finished} of ${plan.quotes.length} steps done`} value={Math.round((finished / plan.quotes.length) * 100)} /> : null}
        {flow.note ? LIVE[flow.phase] ? <Spinner label={flow.note} /> : <Text size="sm">{flow.note}</Text> : null}
        {flow.error ? (
          <Callout tone={flow.phase === "stalled" ? "warning" : "danger"}>
            <Text size="sm">{flow.error}</Text>
          </Callout>
        ) : null}
        <Well>
          <Row justify="between" align="center" gap="sm" wrap>
            <Figure label="Estimated total" value={totalText} note={plan ? `${plan.quotes.length} steps${plan.layout === "compare" ? ", side by side" : ""}` : undefined} />
            <Row gap="xs">
              <Button size="sm" variant="ghost" onPress={() => act("Clearing", board, () => plugin.request("board.reset", { board }))}>
                {LIVE[flow.phase] ? "Stop" : flow.phase === "ready" ? "Cancel" : "Clear"}
              </Button>
              {flow.phase === "ready" && plan && !plan.expired ? (
                <Button size="sm" variant="solid" tone="accent" icon="play" onPress={() => act("Starting", board, () => plugin.request("board.run", { board }))}>
                  Run
                </Button>
              ) : null}
              {board === "flow" && (flow.phase === "failed" || flow.phase === "stalled" || plan?.expired) ? (
                <Button size="sm" variant="outline" icon="refresh" onPress={() => act("Starting", board, () => plugin.request("flow.start", { ask: flow.ask }))}>
                  Plan again
                </Button>
              ) : null}
            </Row>
          </Row>
        </Well>
        {flow.phase === "ready" ? (
          <Text muted size="xs">
            Run confirms every step once and hands the plan to the agent in its terminal.
          </Text>
        ) : null}
      </Tile>
      {rows.map((row, index) => (
        <Stack gap="sm">
          <Row gap="xs" align="center">
            <Heading level={3}>{plan?.layout === "compare" ? "Takes" : `Stage ${index + 1}`}</Heading>
            <Text muted size="xs">
              {plan?.layout === "compare" ? "Same prompt, each model" : index === 0 ? (row.length > 1 ? "Runs in parallel" : "Runs first") : `Uses stage ${index}`}
            </Text>
          </Row>
          <Grid minItemWidth="md" gap="sm">
            {row.map((quote) => (
              <StepCard quote={quote} index={plan!.quotes.indexOf(quote)} />
            ))}
          </Grid>
        </Stack>
      ))}
      {flow.brief ? (
        <Tile>
          <Heading level={3}>What came back</Heading>
          <Markdown content={flow.brief} />
        </Tile>
      ) : null}
      {board === "flow" && plan && (flow.phase === "done" || flow.phase === "ready") ? (
        <Button size="sm" variant="outline" icon="star" onPress={() => act("Saving", board, () => plugin.request("flow.save", {}))}>
          Save this flow
        </Button>
      ) : null}
    </Stack>
  );
}

export function FlowTab() {
  const state = read(boards).flow;
  if (!state) return <Spinner label="Loading the board" />;
  if (state.flow) return <BoardView board="flow" flow={state.flow} plan={state.plan} />;
  const ask = read(flowAsk);
  const start = () => act("Starting the agent", "flow", () => plugin.request("flow.start", { ask: read(flowAsk) }));
  return (
    <Stack gap="md">
      <Section title="Plan a flow" detail="Describe a task. An agent picks the tools with free calls, and nothing paid runs until you press Run." />
      <Textarea label="Task" labelHidden rows={3} value={ask} placeholder="Find the best ramen in Kyoto and make the invite" onChange={(value) => set(flowAsk, value)} />
      <Row justify="end">
        <Button size="sm" variant="solid" tone="accent" icon="layers" disabled={!ask.trim()} onPress={start}>
          Plan it
        </Button>
      </Row>
      <Stack gap="xs">
        <Text muted size="xs">
          Try
        </Text>
        <List label="Ideas">
          {IDEAS.map((idea) => (
            <ListItem title={idea} icon="lightbulb" onPress={() => set(flowAsk, idea)} />
          ))}
        </List>
      </Stack>
      {state.saved.length ? (
        <Stack gap="sm">
          <Section title="Saved flows" detail="Lay one out again as it was, or give it a new subject." />
          <Input label="New subject" labelHidden placeholder="New subject (optional)" value={read(reuseSubject)} onChange={(value) => set(reuseSubject, value)} />
          {state.saved.map((saved) => (
            <Tile>
              <Title name={saved.title} />
              <Text muted size="xs">
                {saved.steps.map((s) => s.label || s.endpoint).join(" → ")}
              </Text>
              <Row gap="xs" justify="end">
                <Button size="xs" variant="ghost" onPress={() => act("Forgetting", "flow", () => plugin.request("flow.forget", { savedId: saved.id }))}>
                  Forget
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onPress={() => act("Laying it out", "flow", () => plugin.request("flow.reuse", { savedId: saved.id, ask: read(reuseSubject) || undefined }))}
                >
                  Lay out again
                </Button>
              </Row>
            </Tile>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}

const studioLoading = new Set<StudioKind>();

async function loadStudio(kind: StudioKind): Promise<void> {
  if (read(studioOptions)[kind] || studioLoading.has(kind)) return;
  studioLoading.add(kind);
  try {
    const { options } = await plugin.request("studio.options", { kind });
    update(studioOptions, (all) => ({ ...all, [kind]: options }));
    set(studioError, null);
  } catch (error) {
    set(studioError, message(error));
  } finally {
    studioLoading.delete(kind);
  }
}

export function StudioTab() {
  const state = read(boards).studio;
  if (state?.flow) return <BoardView board="studio" flow={state.flow} plan={state.plan} />;
  const kind = read(studioKind);
  const options = read(studioOptions)[kind];
  const error = read(studioError);
  // Load only while the tab shows, and after this render: loading changes state.
  if (!options && !error && read(tab) === "studio") setTimeout(() => void loadStudio(kind));
  const pickedIds = read(studioPicked);
  const picked = (options ?? []).filter((o) => pickedIds.includes(o.id));
  const known = picked.filter((o) => o.estimate.max !== null);
  const total = known.reduce((sum, o) => sum + (o.estimate.max ?? 0), 0);
  const open = picked.length - known.length;
  const prompt = read(studioPrompt);
  const ready = prompt.trim().length > 0 && picked.length >= 2;
  const toggle = (id: string, on: boolean) => update(studioPicked, (ids) => (on ? [...ids, id].slice(0, 4) : ids.filter((x) => x !== id)));
  const providers = [...new Set((options ?? []).map((o) => o.providerName))];
  return (
    <Stack gap="md">
      <Section title="Compare models" detail="One prompt, two to four models, every take side by side." />
      <Textarea
        label="Prompt"
        labelHidden
        rows={3}
        value={prompt}
        placeholder={`Describe the ${kind === "image" ? "image" : "clip"}. The same prompt goes to every model you pick.`}
        onChange={(value) => set(studioPrompt, value)}
      />
      <RadioGroup
        label="Kind"
        labelHidden
        orientation="horizontal"
        value={kind}
        options={[
          { value: "image", label: "Image" },
          { value: "video", label: "Video" },
        ]}
        onChange={(value) => {
          set(studioKind, value as StudioKind);
          set(studioPicked, []);
        }}
      />
      {error ? (
        <Callout tone="warning" title="Could not read the models">
          <Stack gap="xs">
            <Text size="sm">{error}</Text>
            <Button size="sm" variant="outline" icon="refresh" onPress={() => { set(studioError, null); void loadStudio(kind); }}>
              Try again
            </Button>
          </Stack>
        </Callout>
      ) : options === null ? (
        <Spinner label="Reading the models and their prices" />
      ) : options.length === 0 ? (
        <EmptyState icon="star" title="No models" description="Monid returned no models the studio can drive with a prompt alone." />
      ) : (
        <Stack gap="md">
          {providers.map((provider) => (
            <Stack gap="xs">
              <Heading level={3}>{provider}</Heading>
              {options
                .filter((o) => o.providerName === provider)
                .map((o) => (
                  <Checkbox
                    label={o.label}
                    description={price(o.estimate)}
                    checked={pickedIds.includes(o.id)}
                    disabled={!pickedIds.includes(o.id) && pickedIds.length >= 4}
                    onChange={(on) => toggle(o.id, on)}
                  />
                ))}
            </Stack>
          ))}
        </Stack>
      )}
      <Tile tone={ready ? "warning" : undefined}>
        <Well>
          <Row justify="between" align="center" gap="sm" wrap>
            <Figure
              label={picked.length ? `${picked.length} model${picked.length === 1 ? "" : "s"}` : "Pick two to four"}
              value={picked.length ? (known.length ? `${open ? "at least " : ""}${usd(total)}` : "Billed on use") : "–"}
              note={open ? `${open} billed on use` : undefined}
            />
            <Button size="sm" variant="solid" tone="accent" disabled={!ready} onPress={() => act("Pricing", "studio", () => plugin.request("studio.send", { kind, prompt, optionIds: pickedIds }))}>
              Get a quote
            </Button>
          </Row>
        </Well>
        <Text muted size="xs">
          Quoting is free. Nothing runs until you press Run.
        </Text>
      </Tile>
    </Stack>
  );
}
