// Building blocks that give every tab the same hierarchy, after the Paseo Monid plugin: a heading
// per card, the price as the largest number in a quiet tinted block, status shown by a coloured
// edge and a soft badge, everything secondary muted and small.

import { Badge, Box, Code, Heading, Row, Stack, Text, type OrcaNode } from "orca";

import type { JsonObject } from "../shared/contracts";

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

/** A card on the theme's card surface; `tone` colours its edge to say what state it is in. */
export function Tile({ children, tone }: { children?: OrcaNode; tone?: Tone }) {
  return (
    <Box border={tone && tone !== "neutral" ? tone : true} radius="lg" padding="md" background="card">
      <Stack gap="sm">{children}</Stack>
    </Box>
  );
}

/** A tinted block inside a card for the one number that matters, with its actions. */
export function Well({ children, tone }: { children?: OrcaNode; tone?: Tone }) {
  return (
    <Box radius="md" padding="sm" background={tone && tone !== "neutral" ? tone : "muted"}>
      {children}
    </Box>
  );
}

/** A card's name with an optional badge beside it, then the provider and endpoint on their own
 *  line so a long path never squeezes the name. */
export function Title({ name, provider, endpoint, end }: { name: string; provider?: string; endpoint?: string; end?: OrcaNode }) {
  return (
    <Stack gap="xs">
      <Row justify="between" align="start" gap="sm">
        <Text size="md" weight="semibold">
          {name}
        </Text>
        {end ?? null}
      </Row>
      {provider || endpoint ? (
        <Text muted size="xs">
          {provider ? `${provider} ` : ""}
          {endpoint ? <Code>{endpoint}</Code> : null}
        </Text>
      ) : null}
    </Stack>
  );
}

/** A section's heading and one line saying what it is for. */
export function Section({ title, detail, end }: { title: string; detail?: string; end?: OrcaNode }) {
  return (
    <Row justify="between" align="end" gap="sm">
      <Stack gap="xs">
        <Heading level={2}>{title}</Heading>
        {detail ? (
          <Text muted size="sm">
            {detail}
          </Text>
        ) : null}
      </Stack>
      {end ?? null}
    </Row>
  );
}

/** A small label over a large figure, with an optional note under it. */
export function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Stack gap="none">
      <Text muted size="xs">
        {label}
      </Text>
      <Heading level={2}>{value}</Heading>
      {note ? (
        <Text muted size="xs">
          {note}
        </Text>
      ) : null}
    </Stack>
  );
}

const HEALTH: Record<string, { label: string; tone: Tone }> = {
  healthy: { label: "Healthy", tone: "success" },
  stable: { label: "Stable", tone: "neutral" },
  degraded: { label: "Degraded", tone: "warning" },
  outage: { label: "Outage", tone: "danger" },
};

/** Endpoint health and its usual run time, as Monid reports them; nothing when it reports neither. */
export function Health({ metrics }: { metrics: JsonObject | null | undefined }) {
  const status = typeof metrics?.status === "string" ? HEALTH[metrics.status] : undefined;
  const p50 = (metrics?.runTimeMs as { p50?: number } | undefined)?.p50;
  if (!status && !p50) return null;
  return (
    <Row gap="xs" align="center">
      {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
      {p50 ? (
        <Text muted size="xs">
          {`Typical run ${(p50 / 1000).toFixed(p50 < 10_000 ? 1 : 0)} s`}
        </Text>
      ) : null}
    </Row>
  );
}

const RUN_STATUS: Record<string, { label: string; tone: Tone }> = {
  COMPLETED: { label: "Completed", tone: "success" },
  FAILED: { label: "Failed", tone: "danger" },
  BLOCKED: { label: "Blocked", tone: "danger" },
  STOPPED: { label: "Stopped", tone: "neutral" },
  TIMED_OUT: { label: "Timed out", tone: "danger" },
};

/** A Monid run status in words, with its tone. */
export function runStatus(status: string | undefined): { label: string; tone: Tone } {
  if (!status) return { label: "Unknown", tone: "neutral" };
  return RUN_STATUS[status] ?? { label: status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " "), tone: "neutral" };
}
