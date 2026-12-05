"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowLeft, Search, TriangleAlert } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { relativeTime } from "@/lib/format";
import { HUB_STATES, NO_HUB_FILTERS, filterHubModels, hubFacets, type HubDoc, type HubFilters, type HubModel, type HubSaleState } from "@/lib/models-hub-view";
import { StatusLamp } from "@/components/ui/StatusLamp";
import { StateBlock } from "@/components/states/StateBlock";
import { CapabilityIcons } from "./CapabilityIcons";
import { HubDetail } from "./HubDetail";
import { STATE_TONE, balanceShort, priceShort } from "./hub-text";
import "./models-hub.css";

/**
 * The Models hub's screen: the list on the left, the chosen model on the right, the choice in the URL (?model=<id>) so it
 * survives a refresh and can be linked. Choosing a model only changes the address (the History API, which Next keeps in step
 * with useSearchParams): nothing is read again, and nothing is written. On a phone the list and the detail take turns, with a
 * back key; from 768 px they sit side by side, the list compact until 1280 px.
 */
/** The history-state key on an entry pushed by opening a model from the list (the back key reads it). */
const FROM_LIST = "nsModelsHubFromList";

export function ModelsHub({ doc, switchOffHint = null }: { doc: HubDoc; switchOffHint?: string | null }) {
  const { t } = useI18n();
  const h = t.modelsHub;
  const params = useSearchParams();
  const pathname = usePathname() ?? "/owner/models";
  const selectedId = params?.get("model") ?? null;
  const [filters, setFilters] = useState<HubFilters>(NO_HUB_FILTERS);
  const facets = useMemo(() => hubFacets(doc.models), [doc.models]);
  const shown = useMemo(() => filterHubModels(doc.models, filters), [doc.models, filters]);
  const selected = selectedId ? doc.models.find((m) => m.id === selectedId) ?? null : null;
  const attentionTotal = doc.models.filter((m) => m.attention.length > 0).length;
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);

  // A model opened from the list marks its history entry, so the back key knows the entry before it is that list.
  const openModel = (id: string) => {
    window.history.pushState(selectedId ? null : { [FROM_LIST]: true }, "", `${pathname}?model=${encodeURIComponent(id)}`);
  };
  // The back key is the browser's Back when the list is the entry before: pushing the list again would leave two entries,
  // and one Back would only return to the model instead of leaving the page. Opened from a link, a refresh or another model,
  // there is no list behind it to go back to, so the address is replaced rather than stacked.
  const back = () => {
    const state: unknown = window.history.state;
    if (state && typeof state === "object" && (state as Record<string, unknown>)[FROM_LIST] === true) window.history.back();
    else window.history.replaceState(null, "", pathname);
  };

  // The model last open: where focus returns when the list comes back (the back key, or the browser's own Back).
  const lastOpen = useRef<string | null>(null);
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const narrow = typeof window !== "undefined" && window.matchMedia?.("(max-width: 767px)").matches === true;
    if (selectedId) {
      lastOpen.current = selectedId;
      // On a phone the detail replaces the list, so the row that opened it is gone (display:none) and focus would fall to
      // <body>: start the detail at its top and put focus on its heading.
      if (narrow) {
        window.scrollTo({ top: 0 });
        detailRef.current?.querySelector<HTMLElement>("[data-detail-focus]")?.focus({ preventScroll: true });
      }
      return;
    }
    // The list is back (and visible again): focus the row that was open, if the filters still show it.
    const id = lastOpen.current;
    lastOpen.current = null;
    if (id) document.querySelector<HTMLElement>(`[data-model="${id.replace(/["\\]/g, "\\$&")}"]`)?.focus({ preventScroll: !narrow });
  }, [selectedId]);

  const set = <K extends keyof HubFilters>(k: K, v: HubFilters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const filtered = filters !== NO_HUB_FILTERS && JSON.stringify(filters) !== JSON.stringify(NO_HUB_FILTERS);

  return (
    <div className="mh-root" data-selected={selectedId ? "true" : undefined} data-testid="models-hub">
      <aside className="mh-list" aria-label={h.list.label}>
        <div className="mh-filters" role="search">
          <label className="mh-search" htmlFor={searchId}>
            <Search aria-hidden size={16} />
            <span className="sr-only">{h.list.search}</span>
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              value={filters.q}
              placeholder={h.list.searchPh}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => set("q", e.target.value)}
            />
          </label>
          <div className="mh-selects">
            <label>
              <span className="sr-only">{h.list.provider}</span>
              <select value={filters.provider} onChange={(e) => set("provider", e.target.value)} aria-label={h.list.provider}>
                <option value="all">{h.list.allProviders}</option>
                {facets.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">{h.list.capability}</span>
              <select value={filters.capability} onChange={(e) => set("capability", e.target.value)} aria-label={h.list.capability}>
                <option value="all">{h.list.allCapabilities}</option>
                {facets.capabilities.map((c) => (
                  <option key={c} value={c}>
                    {(h.capability as Record<string, string>)[c] ?? c}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">{h.list.status}</span>
              <select value={filters.state} onChange={(e) => set("state", e.target.value as HubSaleState | "all")} aria-label={h.list.status}>
                <option value="all">{h.list.allStatuses}</option>
                {HUB_STATES.map((s) => (
                  <option key={s} value={s}>
                    {/* A short label where one exists: the select is as wide as the list column, and the reason is in the row. */}
                    {(h.stateOption as Partial<Record<HubSaleState, string>>)[s] ?? h.state[s]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mh-filter-foot">
            <button type="button" className="mh-toggle" aria-pressed={filters.attention} onClick={() => set("attention", !filters.attention)}>
              <TriangleAlert aria-hidden size={14} />
              {h.list.attention}
              <span className="mh-count">{attentionTotal}</span>
            </button>
            <span className="mh-muted" aria-live="polite">
              {fmt(h.list.count, { shown: shown.length, total: doc.models.length })}
            </span>
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="mh-empty">
            <StateBlock compact>{h.list.none}</StateBlock>
            {filtered && (
              <button
                type="button"
                className="mh-toggle"
                onClick={() => {
                  setFilters(NO_HUB_FILTERS);
                  // The button is gone once the list refills: focus would fall to <body>. The search is where a new look starts.
                  searchRef.current?.focus();
                }}
              >
                {h.list.clear}
              </button>
            )}
          </div>
        ) : (
          <ul className="mh-rows" role="list">
            {shown.map((m) => (
              <li key={m.id}>
                <HubRow m={m} current={m.id === selectedId} onOpen={() => openModel(m.id)} pathname={pathname} />
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section ref={detailRef} className="mh-detail" aria-label={selected ? selected.displayName : h.pick.title}>
        {selectedId && (
          <a
            className="mh-back"
            href={pathname}
            onClick={(e) => {
              e.preventDefault();
              back();
            }}
          >
            <ArrowLeft aria-hidden size={16} />
            {h.back}
          </a>
        )}
        {selected ? (
          <HubDetail key={selected.id} m={selected} doc={doc} switchOffHint={switchOffHint} />
        ) : selectedId ? (
          <div tabIndex={-1} data-detail-focus="">
          <StateBlock tone="warn" role="status">
            {fmt(h.notFound, { id: selectedId })}
          </StateBlock>
          </div>
        ) : (
          <div className="mh-pick">
            <StateBlock title={h.pick.title} centered>
              <span className="block">{h.pick.body}</span>
              <span className="mt-2 block">{fmt(h.pick.attention, { n: attentionTotal, total: doc.models.length })}</span>
            </StateBlock>
          </div>
        )}
      </section>
    </div>
  );
}

function HubRow({ m, current, onOpen, pathname }: { m: HubModel; current: boolean; onOpen: () => void; pathname: string }) {
  const { t, locale } = useI18n();
  const h = t.modelsHub;
  const price = priceShort(m, h, locale);
  const balance = balanceShort(m, h);
  return (
    <a
      className="mh-row"
      href={`${pathname}?model=${encodeURIComponent(m.id)}`}
      aria-current={current ? "true" : undefined}
      data-model={m.id}
      onClick={(e) => {
        // A middle click or a modified click opens a new tab as any link does; a plain one only changes the address.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onOpen();
      }}
    >
      <span className="mh-row-head">
        <span className="mh-row-name">{m.displayName}</span>
        {m.attention.length > 0 && (
          <span className="mh-flag" title={fmt(h.list.flags, { n: m.attention.length })}>
            <TriangleAlert aria-hidden size={13} />
            <span className="sr-only">{fmt(h.list.flags, { n: m.attention.length })}</span>
            <span aria-hidden>{m.attention.length}</span>
          </span>
        )}
      </span>
      <span className="mh-row-sub">
        <span className="mh-row-provider">{m.providerName}</span>
        <CapabilityIcons caps={m.capabilities} labels={h.capability} />
      </span>
      <StatusLamp tone={STATE_TONE[m.state]} label={h.state[m.state]} />
      <span className="mh-row-meta">
        <span data-tone={price.warn ? "warn" : undefined}>{price.text}</span>
        <StatusLamp tone={balance.tone} label={balance.text} />
        <span data-tone={m.failures && m.failures.failed > 0 ? "warn" : undefined}>
          {m.failures ? fmt(h.list.failures, { n: m.failures.failed }) : h.list.failuresUnknown}
        </span>
        {/* A refusal for want of balance met while routing counts no failed job, and must still show. */}
        {m.failures && m.failures.failed === 0 && m.failures.lastQuotaAt && (
          <span data-tone="fail">{fmt(h.list.refused, { when: relativeTime(m.failures.lastQuotaAt, locale) })}</span>
        )}
      </span>
    </a>
  );
}

/** "Read 3 minutes ago", for the page's head. */
export function AsOfLine({ iso }: { iso: string }) {
  const { t, locale } = useI18n();
  // Seconds tick between the server's render and the browser's: the words may differ by one, which is not an error.
  return (
    <span className="mh-muted" suppressHydrationWarning>
      {fmt(t.modelsHub.asOf, { when: relativeTime(iso, locale) })}
    </span>
  );
}
