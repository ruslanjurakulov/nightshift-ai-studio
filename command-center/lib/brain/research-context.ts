import type { ChannelFacts } from "@/lib/brain/prompt";

const READERS = {
  channel: "research_own_channel",
  competitors: "research_competitors_view",
  comments: "research_comment_themes",
} as const;

type ResearchKind = keyof typeof READERS;
export const RESEARCH_CONTEXT_KINDS: readonly ResearchKind[] = Object.keys(READERS) as ResearchKind[];
export type ResearchContext = Partial<Record<ResearchKind, {
  source: "youtube" | "nightshift";
  asOf: string | null;
  refreshing: boolean;
}>>;

const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

function readTimestamp(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Persist only the categories of data passed to the model, without storing the research itself again. */
export function researchContextFor(facts: ChannelFacts): ResearchContext | undefined {
  const context: ResearchContext = {};
  if (facts.source === "nightshift") {
    const present = { channel: facts.ownRecent.length, competitors: facts.competitorTop.length, comments: facts.audienceAsks.length };
    for (const kind of RESEARCH_CONTEXT_KINDS) {
      if (present[kind]) context[kind] = { source: "nightshift", asOf: null, refreshing: false };
    }
  } else {
    for (const kind of RESEARCH_CONTEXT_KINDS) {
      const envelope = record(facts.research?.[READERS[kind]]);
      const data = record(envelope?.data);
      if (!data || data.truncated === true || !envelope || (envelope.status !== "ok" && envelope.status !== "refreshing")) continue;
      if (envelope.source !== "youtube" && envelope.source !== "nightshift") continue;
      if (kind === "channel" && !record(data.analytics)) continue;
      if (kind === "comments" && !(typeof data.total_comments === "number" && data.total_comments > 0)) continue;
      // The competitors reader can say "ok" for saved references before YouTube has supplied any stats.
      if (kind === "competitors" && !(Array.isArray(data.competitors) && data.competitors.some((item) => {
        const competitor = record(item);
        return competitor?.status === "resolved" && (record(competitor.channel) || (Array.isArray(competitor.videos) && competitor.videos.length > 0));
      }))) continue;
      context[kind] = { source: envelope.source, asOf: readTimestamp(envelope.fetched_at), refreshing: envelope.status === "refreshing" };
    }
  }
  return Object.keys(context).length ? context : undefined;
}

/** A stored assistant payload is untrusted. Render only the known categories, source labels and normalized dates. */
export function readResearchContext(value: unknown): ResearchContext | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const context: ResearchContext = {};
  for (const kind of RESEARCH_CONTEXT_KINDS) {
    const entry = record(raw[kind]);
    if (entry?.source === "youtube" || entry?.source === "nightshift") {
      context[kind] = { source: entry.source, asOf: readTimestamp(entry.asOf), refreshing: entry.refreshing === true };
    }
  }
  return Object.keys(context).length ? context : undefined;
}
