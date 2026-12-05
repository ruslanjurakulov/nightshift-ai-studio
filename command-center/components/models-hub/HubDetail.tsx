"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, TriangleAlert } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { relativeTime } from "@/lib/format";
import { formatNumber, formatSignificant } from "@/lib/number-format";
import { postOperator } from "@/lib/operator-post";
import { operatorFailureText } from "@/lib/setup-errors";
import { dayOf } from "@/lib/models-discovery";
import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { ATTENTION_FLAGS, balanceKnown, type HubDoc, type HubModel, type HubReason, type SectionRead } from "@/lib/models-hub-view";
import { AvailabilityField, ModelTerms, useAvailabilityChange } from "@/components/models/ModelAvailabilityBoard";
import { SwitchRow, useModelSwitchActions } from "@/components/models/ModelSwitchBoard";
import { CreditPricesEditor } from "@/components/credits/CreditPricesEditor";
import { OwnerPriceHistory } from "@/components/credits/OwnerPriceHistory";
import { BalanceForm } from "@/components/owner-analytics/CostForms";
import { StatusLamp } from "@/components/ui/StatusLamp";
import { Chip } from "@/components/ui/Chip";
import { StateBlock } from "@/components/states/StateBlock";
import { ErrorState } from "@/components/ReadError";
import { CapabilityIcons } from "./CapabilityIcons";
import { ScrollEdges } from "./ScrollEdges";
import { STATE_TONE, amountFigure, balanceShort, unitWord, usdFigure } from "./hub-text";
import { providerLabel } from "@/lib/model-switch-text";

type H = ReturnType<typeof useI18n>["t"]["modelsHub"];

/**
 * One model, every question about it, in the order an owner asks them. Each section stands on its own read: one that failed says
 * so (with Retry) while the others render. Every control is an existing one, posting only to its existing audited route:
 *
 *   availability  -> /api/models/availability   (useAvailabilityChange, the Models page's own)
 *   owner switch  -> /api/owner/model-switch     (useModelSwitchActions: preview, confirm, batched OFF)
 *   terms         -> /api/models/terms           (ModelTerms: type-the-id)
 *   price         -> /api/owner/prices           (CreditPricesEditor in its owner-RPC mode, OwnerPriceHistory) — only while
 *                                                 NIGHTSHIFT_OWNER_RPC is on; otherwise read-only, never the direct table write
 *   balances      -> /api/billing/refresh, /api/owner-analytics/balance
 */
/**
 * The owner's sentences that name the server switches (lib/server/config-hints.ts, server-only), handed down by the owner page.
 * Without them the panels show the shared dictionary's plain words, which name no variable.
 */
export interface HubConfigHints {
  switchOff: string;
  editOff: string;
}

export function HubDetail({ m, doc, hints = null }: { m: HubModel; doc: HubDoc; hints?: HubConfigHints | null }) {
  const { t } = useI18n();
  const h = t.modelsHub;
  const availability = useAvailabilityChange(m.admin);

  return (
    <article className="mh-model" aria-labelledby={`mh-${m.id}-title`}>
      <header className="mh-model-head">
        <div className="min-w-0">
          <h2 id={`mh-${m.id}-title`} className="mh-model-name" tabIndex={-1} data-detail-focus="">
            {m.displayName}
          </h2>
          <p className="mh-muted mh-mono">{m.id}</p>
          <p className="mh-model-sub">
            <span>{m.providerName}</span>
            <CapabilityIcons caps={m.capabilities} labels={h.capability} />
          </p>
        </div>
        <StatusLamp tone={STATE_TONE[m.state]} label={h.state[m.state]} size="md" />
      </header>

      {m.attention.length > 0 && (
        <div className="mh-attention" role="note" aria-label={h.needs}>
          <TriangleAlert aria-hidden size={16} />
          <ul role="list">
            {ATTENTION_FLAGS.filter((f) => m.attention.includes(f)).map((f) => (
              <li key={f}>
                <Chip plain tone="warn">
                  {h.attention[f]}
                </Chip>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Section id="status" title={h.sections.status}>
        <StatusSection m={m} h={h} availability={availability} switchOffHint={hints?.switchOff ?? null} />
      </Section>
      <Section id="price" title={h.sections.price}>
        <PriceSection m={m} doc={doc} h={h} editOffHint={hints?.editOff ?? null} />
      </Section>
      <Section id="vendor" title={h.sections.vendor}>
        <VendorSection m={m} h={h} />
      </Section>
      <Section id="account" title={h.sections.account}>
        <AccountSection m={m} doc={doc} h={h} />
      </Section>
      <Section id="verify" title={h.sections.verify}>
        <VerifySection m={m} doc={doc} h={h} />
      </Section>
      <Section id="terms" title={h.sections.terms}>
        <TermsSection m={m} doc={doc} h={h} availability={availability} />
      </Section>
      <Section id="failures" title={h.sections.failures}>
        <FailuresSection m={m} doc={doc} h={h} />
      </Section>
    </article>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section className="mh-sec" id={`mh-${id}`} aria-labelledby={titleId} data-section={id}>
      <h3 id={titleId} className="mh-sec-title">
        {title}
      </h3>
      <div className="mh-sec-body">{children}</div>
    </section>
  );
}

/** A section whose read failed: the generic "could not read" block with Retry, plus what exactly is missing. */
function Unread({ message }: { message: string }) {
  return (
    <div data-unread="true">
      <ErrorState compact message={message} />
    </div>
  );
}

function Missing({ message }: { message: string }) {
  return (
    <div data-missing="true">
      <StateBlock compact>{message}</StateBlock>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mh-def">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function reasonText(r: HubReason, h: H): string {
  const w = h.status.reason;
  if (r.kind === "probe_failed") return fmt(w.probe_failed, { code: r.code ?? "?" });
  if (r.kind === "terms_gate") return w.terms_gate;
  if (r.kind === "not_open") return fmt(w.not_open, { key: r.key });
  return w[r.kind];
}

// ── a. status and visibility ────────────────────────────────────────────────

function StatusSection({ m, h, availability, switchOffHint }: { m: HubModel; h: H; availability: ReturnType<typeof useAvailabilityChange>; switchOffHint: string | null }) {
  const { t } = useI18n();
  return (
    <>
      <dl className="mh-defs">
        <Row label={h.status.state}>
          <StatusLamp tone={STATE_TONE[m.state]} label={h.state[m.state]} />
        </Row>
        {m.reasons.length > 0 && (
          <Row label={h.status.why}>
            <ul className="mh-reasons" role="list">
              {m.reasons.map((r, i) => (
                <li key={`${r.kind}-${i}`}>{reasonText(r, h)}</li>
              ))}
            </ul>
          </Row>
        )}
        <Row label={h.status.shutdown}>
          {m.shutdown ? (
            <span data-tone={m.shutdown.past || m.shutdown.soon ? "warn" : undefined}>
              {fmt(m.shutdown.past ? h.status.shutdownPast : h.status.shutdownOn, { date: m.shutdown.on })}
            </span>
          ) : (
            <span className="mh-muted">{h.status.noShutdown}</span>
          )}
        </Row>
      </dl>
      <div className="mh-control">
        <AvailabilityField model={m.admin} change={availability} />
      </div>
      <div className="mh-sub">
        <h4 className="mh-sub-title">{h.status.switchTitle}</h4>
        {m.switch.state === "off" ? (
          <div data-switch="off">
            <StateBlock compact>{switchOffHint ?? h.status.switchOff}</StateBlock>
          </div>
        ) : m.switch.state === "not_enabled" ? (
          <Missing message={t.modelSwitch.unsupported} />
        ) : m.switch.state === "forbidden" ? (
          <Missing message={t.modelSwitch.ownerOnly} />
        ) : m.switch.state === "failed" ? (
          <Unread message={t.modelSwitch.failed} />
        ) : (
          <SwitchPanel sw={m.switch} />
        )}
      </div>
    </>
  );
}

function SwitchPanel({ sw }: { sw: Extract<HubModel["switch"], { state: "ok" }> }) {
  const { t } = useI18n();
  const s = t.modelsHub.status;
  const { switchOn, switchOff, msg, dialog, when } = useModelSwitchActions();
  return (
    <div className="mh-switch">
      {dialog}
      {!sw.enforced && (
        <StateBlock tone="warn" title={t.modelSwitch.notInForce.title} role="status">
          {t.modelSwitch.notInForce.body}
        </StateBlock>
      )}
      {sw.provider ? (
        <>
          <div>
            <p className="mh-label">{s.switchProvider}</p>
            <SwitchRow
              scope="provider"
              id={sw.provider.provider}
              name={providerLabel(sw.provider)}
              info={sw.provider.switch}
              hidden={sw.provider.hidden}
              providerOff={false}
              enforced={sw.enforced}
              when={when}
              models={sw.provider.models.length}
              onOff={switchOff}
              onOn={switchOn}
            />
          </div>
          {sw.model ? (
            <div>
              <p className="mh-label">{s.switchModel}</p>
              <SwitchRow
                scope="model"
                id={sw.model.id}
                name={sw.model.displayName}
                info={sw.model.switch}
                hidden={sw.model.hidden}
                providerOff={sw.provider.hidden}
                enforced={sw.enforced}
                when={when}
                models={1}
                onOff={switchOff}
                onOn={switchOn}
              />
            </div>
          ) : (
            <p className="mh-muted">{s.switchNoRow}</p>
          )}
        </>
      ) : (
        <p className="mh-muted">{s.switchNoRow}</p>
      )}
      <p role="status" aria-live="polite" className="mh-msg">
        {msg ? <span data-tone={msg.ok ? "ok" : "fail"}>{msg.text}</span> : null}
      </p>
    </div>
  );
}

// ── b. customer price ───────────────────────────────────────────────────────

function readNote(read: SectionRead, unread: string, missing: string): ReactNode | null {
  if (read === "failed" || read === "second_factor") return <Unread message={unread} />;
  if (read === "missing") return <Missing message={missing} />;
  return null;
}

function PriceSection({ m, doc, h, editOffHint }: { m: HubModel; doc: HubDoc; h: H; editOffHint: string | null }) {
  const { t, locale } = useI18n();
  const p = h.priceSec;
  // By table, not Intl: the server and the browser must print the same figure (lib/number-format.ts).
  const figure = (n: number, digits = 8) => formatSignificant(n, locale, digits);
  const partName = (part: string) => (p.parts as Record<string, string>)[part] ?? part;
  const unitSet = new Set(m.units);
  const priceList = doc.priceList?.filter((x) => unitSet.has(x.unit)) ?? [];
  const history = doc.history?.state === "ok" ? doc.history.entries.filter((e) => unitSet.has(e.unit)) : null;
  const historyTruncated = doc.history?.state === "ok" && doc.history.truncated === true;
  const historyLimit = doc.history?.state === "ok" ? (doc.history.limit ?? doc.history.entries.length) : 0;
  const read = readNote(doc.reads.prices, p.unread, p.missing);

  return (
    <>
      {read ??
        (m.price.kind === "no_unit" ? (
          <StateBlock tone="warn" compact>
            {p.noUnit}
          </StateBlock>
        ) : m.price.kind === "priced" ? (
          <ScrollEdges className="mh-table-wrap scroll-focus" label={`${h.sections.price} · ${t.common.scrollTable}`}>
            <table className="mh-table">
              <thead>
                <tr>
                  <th scope="col">{p.variant}</th>
                  <th scope="col" className="mh-num">
                    {p.rate}
                  </th>
                  <th scope="col" className="mh-num">
                    {p.margin}
                  </th>
                  <th scope="col" className="mh-num">
                    {p.charged}
                  </th>
                  <th scope="col">{p.updated}</th>
                </tr>
              </thead>
              <tbody>
                {m.price.rows.map((r) => (
                  <tr key={r.unit}>
                    <th scope="row">
                      <span className="block">{r.base ? p.baseRow : r.parts.length ? r.parts.map(partName).join(" · ") : p.flat}</span>
                      <span className="mh-muted mh-mono block">{r.unit}</span>
                    </th>
                    {r.rate === null ? (
                      <td colSpan={3} data-tone="warn">
                        {p.noRow}
                      </td>
                    ) : (
                      <>
                        <td className="mh-num">{figure(r.rate)}</td>
                        <td className="mh-num">{r.margin ? `+${figure(r.margin * 100, 4)}%` : "0%"}</td>
                        <td className="mh-num">{figure(r.charged ?? r.rate, 6)}</td>
                      </>
                    )}
                    <td className="mh-muted">{r.updatedAt ? relativeTime(r.updatedAt, locale) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollEdges>
        ) : null)}

      {m.shared.length > 0 && (
        <p className="mh-shared" data-tone="warn" role="note">
          {fmt(p.shared, {
            n: new Set(m.shared.flatMap((s) => s.models.map((x) => x.id))).size,
            names: [...new Map(m.shared.flatMap((s) => s.models.map((x) => [x.id, x.name] as const))).values()].join(", "),
          })}
        </p>
      )}

      {m.price.kind !== "no_unit" && (
        <div className="mh-sub" data-price-edit={doc.priceEdit.state}>
          <h4 className="mh-sub-title">{p.editTitle}</h4>
          {doc.priceEdit.state === "on" && doc.priceList !== null ? (
            <>
              <p className="mh-muted">{p.editHint}</p>
              {/* rpc is always passed: in this mode the editor saves and deletes through /api/owner/prices only. */}
              <CreditPricesEditor prices={priceList} canEdit rpc={{ maxRatio: doc.priceEdit.maxRatio }} ledgerUnits={m.units} />
              {doc.history?.state === "unsupported" ? null : historyTruncated && history?.length === 0 ? (
                // The read held only the newest changes and none of them is this model's: "none" would be a guess.
                <p className="mh-muted" data-history="truncated-none">
                  {fmt(p.historyNoneTruncated, { n: historyLimit })}
                </p>
              ) : (
                <>
                  <OwnerPriceHistory history={history} prices={priceList} maxRatio={doc.priceEdit.maxRatio} />
                  {historyTruncated && (
                    <p className="mh-muted" data-history="truncated">
                      {fmt(p.historyTruncated, { n: historyLimit })}
                    </p>
                  )}
                </>
              )}
            </>
          ) : doc.priceEdit.state === "failed" ? (
            // Whether this page may edit could not be read: read-only, and say so with Retry (never "needs migration 0107").
            <Unread message={p.editFailed} />
          ) : doc.priceEdit.state === "on" ? (
            // Editing is on, but the list itself could not be read: nothing to edit against, and the read note above says why.
            <p className="mh-muted">{p.unread}</p>
          ) : (
            <StateBlock compact>
              <span className="block">{doc.priceEdit.state === "unsupported" ? p.editUnsupported : (editOffHint ?? p.editOff)}</span>
              <Link className="mh-link" href="/credits#credit-prices" prefetch={false}>
                {p.creditsLink} →
              </Link>
            </StateBlock>
          )}
        </div>
      )}
    </>
  );
}

// ── c. vendor cost ──────────────────────────────────────────────────────────

function VendorSection({ m, h }: { m: HubModel; h: H }) {
  const { locale } = useI18n();
  const v = m.vendor;
  const unit = (h.vendor.units as Record<string, string>)[v.unit ?? "unknown"] ?? h.vendor.units.unknown;
  return (
    <>
      <p className="mh-muted">{h.vendor.note}</p>
      {v.options.length === 0 ? (
        <StateBlock tone="warn" compact>
          {h.vendor.none}
        </StateBlock>
      ) : (
        <>
          <p className="mh-tags">
            <Chip plain tone={v.estimate ? "warn" : undefined}>
              {v.estimate ? h.vendor.estimate : h.vendor.confirmed}
            </Chip>
            <span className="mh-muted">{v.asOf ? fmt(h.vendor.asOf, { date: v.asOf }) : h.vendor.asOfUnknown}</span>
            {v.variantsBy && <span className="mh-muted">{fmt(h.vendor.variantsBy, { by: v.variantsBy })}</span>}
          </p>
          <ul className="mh-options" role="list">
            {v.options.map((o) => (
              <li key={o.key}>
                <span>{o.key === "base" ? h.vendor.base : o.key}</span>
                <span className="mh-num">{fmt(h.vendor.perUnit, { usd: usdFigure(o.usd, locale), unit })}</span>
              </li>
            ))}
          </ul>
          {v.unpricedVariants.length > 0 && <p className="mh-muted">{fmt(h.vendor.unpriced, { list: v.unpricedVariants.join(", ") })}</p>}
        </>
      )}
    </>
  );
}

// ── d. vendor account ───────────────────────────────────────────────────────

function AccountSection({ m, doc, h }: { m: HubModel; doc: HubDoc; h: H }) {
  const { t, locale } = useI18n();
  const a = m.account;
  const ac = h.account;
  const balance = balanceShort(m, h);
  const forms = t.shell.creditUnit;
  const reading = (r: typeof a.api) =>
    r ? (
      fmt(ac.reading, {
        amount: r.remaining === null ? ac.unknown : formatNumber(r.remaining, locale, 2),
        // NaN selects the general form: "unknown credits", not the singular.
        unit: unitWord(r.unit, r.remaining ?? Number.NaN, locale, forms),
        when: relativeTime(r.checkedAt, locale),
      })
    ) : (
      <span className="mh-muted">{ac.none}</span>
    );

  return (
    <>
      <dl className="mh-defs">
        <Row label={ac.billing}>{a.name ?? <span className="mh-muted">{fmt(ac.noAccount, { provider: m.provider })}</span>}</Row>
        {doc.reads.runway === "ok" || a.status !== null ? (
          <>
            <Row label={ac.status}>
              <StatusLamp
                tone={balance.tone}
                label={a.status === "unknown" && balanceKnown(a) ? ac.runwayUnknown : a.status ? ac.statusWord[a.status] : ac.unknown}
              />
            </Row>
            <Row label={ac.left}>
              {a.left ? (
                <>
                  {amountFigure(a.left.amount, a.left.unit, locale, forms)}{" "}
                  {/* Whose figure it is, in words: our ledger's top-ups minus spend is an estimate, never a vendor's measurement. */}
                  <span className="mh-muted" data-left-source={a.leftSource ?? "unrecorded"}>
                    ({a.leftSource ? ac.leftSource[a.leftSource] : ac.leftSource.unrecorded})
                  </span>
                </>
              ) : (
                <span className="mh-muted">{ac.unknown}</span>
              )}
            </Row>
            <Row label={ac.runsOut}>
              {a.runsOut === null ? (
                <span className="mh-muted">{ac.unknown}</span>
              ) : a.runsOut === "never" ? (
                ac.never
              ) : (
                // Under one day rounds to "0 days", which reads as "already out": say it in words.
                a.runsOut < 1 ? ac.lessThanDay : fmt(ac.days, { n: Math.floor(a.runsOut) })
              )}
            </Row>
          </>
        ) : null}
      </dl>
      {(doc.reads.runway === "failed" || doc.reads.runway === "second_factor") && <Unread message={ac.runwayUnread} />}
      {a.autoRecharge && <p className="mh-muted">{ac.autoRecharge}</p>}
      {a.quotaAt && <p data-tone="fail">{fmt(ac.quotaAt, { when: relativeTime(a.quotaAt, locale) })}</p>}

      <div className="mh-sub">
        <h4 className="mh-sub-title">{ac.readings}</h4>
        {doc.reads.balances === "ok" ? (
          <dl className="mh-defs">
            <Row label={ac.api}>{reading(a.api)}</Row>
            <Row label={ac.manual}>{reading(a.manual)}</Row>
          </dl>
        ) : doc.reads.balances === "missing" ? (
          <Missing message={h.notInstalled} />
        ) : (
          <Unread message={ac.readingsUnread} />
        )}
        <p className="mh-muted">{a.automatic ? ac.automatic : ac.notAutomatic}</p>
      </div>

      <div className="mh-actions">
        {a.automatic && <RefreshBalances h={h} />}
        {a.topUpUrl && (
          <a className="mh-link" href={a.topUpUrl} target="_blank" rel="noopener noreferrer">
            {ac.topUp} <ArrowUpRight aria-hidden size={14} />
            <span className="sr-only"> {ac.newTab}</span>
          </a>
        )}
        <Link className="mh-link" href={ownerToolHref("/owner-analytics/runway")} prefetch={false}>
          {ac.runwayLink} →
        </Link>
      </div>
      <details className="mh-enter">
        <summary>{ac.enter}</summary>
        <BalanceForm provider={a.billingId ?? m.provider.toLowerCase()} />
      </details>
    </>
  );
}

/** Dispatches the read-only balance workflow through the existing route; "started" only when the server said so. */
function RefreshBalances({ h }: { h: H }) {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "busy" | "ok" | "fail">("idle");
  const [why, setWhy] = useState<string | null>(null);
  // A second press in the same tick sees the old state; the ref does not, so one press is one dispatch.
  const inFlight = useRef(false);
  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    setState("busy");
    setWhy(null);
    const out = await postOperator("/api/billing/refresh");
    inFlight.current = false;
    if (out.ok) return setState("ok");
    setWhy(operatorFailureText(t, out, h.account.refreshFailed));
    setState("fail");
  }
  return (
    <span className="mh-refresh">
      <button type="button" className="mh-toggle" onClick={() => void run()} disabled={state === "busy"} aria-busy={state === "busy" || undefined}>
        {state === "busy" ? h.account.refreshing : h.account.refresh}
      </button>
      <span role="status" aria-live="polite">
        {state === "ok" && <span data-tone="ok">{h.account.refreshQueued}</span>}
        {state === "fail" && <span data-tone="fail">{why ?? h.account.refreshFailed}</span>}
      </span>
    </span>
  );
}

// ── e. verification ─────────────────────────────────────────────────────────

function VerifySection({ m, doc, h }: { m: HubModel; doc: HubDoc; h: H }) {
  const { locale } = useI18n();
  const v = h.verify;
  const probeLimit = doc.limits?.probes ?? null;
  return (
    <>
      <p data-tone={m.admin.verifiedAt ? "ok" : "warn"}>
        {m.admin.verifiedAt ? (
          <>
            {fmt(v.verified, { when: dayOf(m.admin.verifiedAt) })}
            {m.admin.verifiedBy && <span className="mh-muted"> · {fmt(v.by, { who: m.admin.verifiedBy })}</span>}
          </>
        ) : (
          v.notVerified
        )}
      </p>
      <div className="mh-sub">
        <h4 className="mh-sub-title">{v.probes}</h4>
        {m.probes === null ? (
          readNote(doc.reads.probes === "ok" ? "failed" : doc.reads.probes, v.unread, h.notInstalled)
        ) : m.probes.length === 0 && probeLimit !== null ? (
          // The log was read only to its newest N runs: this model's last probe may be older, and may have failed.
          <div data-probes="truncated-none">
            <p className="mh-muted">{fmt(v.noneTruncated, { n: probeLimit })}</p>
            <p data-tone="warn">{v.lastUnknown}</p>
          </div>
        ) : m.probes.length === 0 ? (
          <p className="mh-muted">{v.none}</p>
        ) : (
          <ul className="mh-probes" role="list">
            {m.probes.map((p, i) => (
              <li key={`${p.at}-${i}`}>
                <StatusLamp tone={p.ok ? "ok" : "fail"} label={p.ok ? v.ok : v.failed} />
                <span className="mh-mono">{p.capability}</span>
                {!p.ok && p.errorCode && <span className="mh-mono" data-tone="fail">{p.errorCode}</span>}
                <span className="mh-muted">{relativeTime(p.at, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="mh-muted">{v.how}</p>
    </>
  );
}

// ── f. terms and access ─────────────────────────────────────────────────────

function TermsSection({ m, doc, h, availability }: { m: HubModel; doc: HubDoc; h: H; availability: ReturnType<typeof useAvailabilityChange> }) {
  const tm = h.terms;
  const termsRead = doc.reads.terms === "ok";
  return (
    <>
      <div className="mh-sub">
        <h4 className="mh-sub-title">{tm.gate}</h4>
        {m.admin.termsGate || m.acceptance ? (
          <ModelTerms
            model={m.admin}
            acceptance={m.acceptance}
            canManage={termsRead}
            disabled={availability.busy || availability.refreshing}
            refresh={availability.refresh}
          />
        ) : (
          <p className="mh-muted">{tm.noGate}</p>
        )}
        {doc.reads.terms === "failed" && <p data-tone="warn">{tm.unread}</p>}
        {doc.reads.terms === "missing" && <p className="mh-muted">{tm.notEnabled}</p>}
      </div>
      <dl className="mh-defs">
        <Row label={tm.entitlement}>{m.admin.entitlement ? <span className="mh-mono">{m.admin.entitlement}</span> : tm.anyone}</Row>
        <Row label={tm.countries}>
          {m.blockedCountries.length === 0 && m.availableCountries.length === 0 ? (
            <span className="mh-muted">{tm.noCountries}</span>
          ) : (
            <>
              {m.availableCountries.length > 0 && <span className="block">{fmt(tm.only, { list: m.availableCountries.join(", ") })}</span>}
              {m.blockedCountries.length > 0 && <span className="block">{fmt(tm.blocked, { list: m.blockedCountries.join(", ") })}</span>}
            </>
          )}
        </Row>
        <Row label={tm.adult}>{m.requiresAdult ? tm.adultYes : <span className="mh-muted">{tm.adultNo}</span>}</Row>
      </dl>
    </>
  );
}

// ── g. recent failures ──────────────────────────────────────────────────────

function FailuresSection({ m, doc, h }: { m: HubModel; doc: HubDoc; h: H }) {
  const { locale } = useI18n();
  const f = h.failures;
  if (m.failures === null) {
    return doc.reads.activity === "missing" ? <Missing message={f.missing} /> : <Unread message={f.unread} />;
  }
  const x = m.failures;
  // No job ran here, but a refusal for want of balance was met while routing (0184's last_quota_at): never "no jobs".
  if (x.jobs === 0 && x.lastQuotaAt === null) return <p className="mh-muted">{f.noJobs}</p>;
  if (x.jobs === 0) {
    return (
      <>
        <p className="mh-muted">{f.period}</p>
        <p data-tone="fail" data-routed-refusal="">
          {fmt(f.routedRefusal, { when: relativeTime(x.lastQuotaAt, locale) })}
        </p>
      </>
    );
  }
  const when = (iso: string | null) => (iso ? relativeTime(iso, locale) : <span className="mh-muted">{f.never}</span>);
  const code = x.lastErrorCode;
  const cause = code ? ((f.cause as Record<string, string>)[code] ?? f.causeUnknown) : null;
  // A job ran, so the newest one had a status: one the read did not carry is unknown, not "not in this period".
  const status = x.lastStatus ? ((f.jobStatus as Record<string, string>)[x.lastStatus] ?? x.lastStatus) : f.statusUnknown;
  return (
    <>
      <p className="mh-muted">{f.period}</p>
      <dl className="mh-counts">
        <div>
          <dt>{f.jobs}</dt>
          <dd>{x.jobs}</dd>
        </div>
        <div>
          <dt>{f.completed}</dt>
          <dd>{x.completed}</dd>
        </div>
        <div data-tone={x.failed > 0 ? "warn" : undefined}>
          <dt>{f.failed}</dt>
          <dd>{x.failed}</dd>
        </div>
        <div data-tone={x.quotaFailed > 0 ? "fail" : undefined}>
          <dt>{f.quota}</dt>
          <dd>{x.quotaFailed}</dd>
        </div>
      </dl>
      <dl className="mh-defs">
        <Row label={f.lastJob}>
          {x.lastStatus ? status : <span className="mh-muted">{status}</span>}
          {x.lastAt && <span className="mh-muted"> · {relativeTime(x.lastAt, locale)}</span>}
        </Row>
        <Row label={f.lastError}>
          {code ? (
            <>
              <span className="mh-mono" data-tone="fail">
                {code}
              </span>
              <span className="block">{cause}</span>
            </>
          ) : x.failed > 0 ? (
            // Failures in the period, but the newest job did not fail: its (absent) error is not theirs.
            <span className="mh-muted" data-earlier-errors="">{f.earlierErrors}</span>
          ) : (
            <span className="mh-muted">{f.never}</span>
          )}
        </Row>
        <Row label={f.lastOk}>{when(x.lastOkAt)}</Row>
        <Row label={f.lastQuota}>{when(x.lastQuotaAt)}</Row>
      </dl>
    </>
  );
}

