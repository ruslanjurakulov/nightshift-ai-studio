import { fmt, type Dictionary } from "@/lib/i18n";
import { rateText, type DiscoveryState } from "@/lib/models-discovery";
import type { HubModel } from "@/lib/models-hub-view";
import type { LampTone } from "@/components/ui/StatusLamp";

type H = Dictionary["modelsHub"];

/** The sale state as a lamp: the words always beside it, colour never alone. */
export const STATE_TONE: Record<DiscoveryState, LampTone> = {
  available: "ok",
  plan_gated: "info",
  needs_probe: "warn",
  not_on_sale: "warn",
  unavailable: "off",
};

/** The list's price cell: the lowest charged rate, or why there is none (never a 0). */
export function priceShort(m: HubModel, h: H, locale: string): { text: string; warn: boolean } {
  if (m.price.kind === "no_unit") return { text: h.price.noUnit, warn: true };
  if (m.price.kind === "unread") return { text: h.price.unknown, warn: true };
  if (m.price.from === null) return { text: h.price.notPriced, warn: true };
  return { text: fmt(h.price.from, { rate: rateText(m.price.from, locale) }), warn: false };
}

/** The list's balance cell: the runway verdict, or "not read" when the runway could not be read. */
export function balanceShort(m: HubModel, h: H): { text: string; tone: LampTone } {
  const s = m.account.status;
  if (s === null) return { text: h.balance.unread, tone: "idle" };
  if (s === "ok") return { text: h.balance.ok, tone: "ok" };
  if (s === "low") return { text: h.balance.low, tone: "warn" };
  if (s === "empty") return { text: h.balance.empty, tone: "fail" };
  return { text: h.balance.unknown, tone: "idle" };
}

