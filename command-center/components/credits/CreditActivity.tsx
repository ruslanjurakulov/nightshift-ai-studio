"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { formatCredits, movesBalance, type CreditTransaction } from "@/lib/credits";
import type { TxnLabel } from "@/lib/account";
import { ErrorState } from "@/components/ReadError";
import { EmptyState } from "@/components/ui";
import "./credit-records.css";

const PAGE = 20;

export type CreditActivityRow = Omit<CreditTransaction, "jobId" | "note"> & {
  label: TxnLabel;
  supportRef: string | null;
};

/** Credit movements in reverse chronological order, with their recorded balance and hold totals. */
export function CreditActivity({ rows }: { rows: CreditActivityRow[] | null }) {
  const { t, locale } = useI18n();
  const cp = t.creditsPage;
  const [shown, setShown] = useState(PAGE);
  const list = useRef<HTMLUListElement>(null);
  const nextItem = useRef<number | null>(null);
  const listId = useId();
  const date = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const label = (key: TxnLabel): string => {
    const [head, purpose] = key.split(".") as [string, string | undefined];
    if (purpose && (head === "reserve" || head === "capture")) return (cp.txn[head] as Record<string, string>)[purpose];
    return (cp.txn as unknown as Record<string, string>)[head];
  };
  const total = (amount: number | null, positive = false) => {
    if (amount === null) return t.status.unknown;
    const formatted = (positive ? "+" : "") + formatCredits(amount, locale);
    // Break long values only at group separators, keeping decimals with their last group.
    const separator = locale === "en" ? "," : "\u00a0";
    const groups = formatted.split(separator);
    if (groups.length === 1) return formatted;
    return groups.map((group, index) => (
      <Fragment key={index}>
        {index > 0 && <wbr />}
        <span className="whitespace-nowrap">{group}{index < groups.length - 1 && separator}</span>
      </Fragment>
    ));
  };

  useEffect(() => {
    const index = nextItem.current;
    if (index === null) return;
    nextItem.current = null;
    list.current?.children.item(index)?.querySelector("h3")?.focus();
  }, [shown]);

  function showMore() {
    if (nextItem.current !== null) return;
    nextItem.current = shown;
    setShown(shown + PAGE);
  }

  return (
    <section className="panel credit-records flex flex-col gap-3 p-5 sm:p-6" aria-labelledby="activity-title">
      <h2 id="activity-title" className="t-section" tabIndex={-1}>
        {cp.activityTitle}
      </h2>
      {rows === null ? (
        <ErrorState compact retryFocusId="activity-title" />
      ) : rows.length === 0 ? (
        <EmptyState>{t.credits.ledgerEmpty}</EmptyState>
      ) : (
        <>
          <ul id={listId} ref={list} className="credit-record-list" role="list">
            {rows.slice(0, shown).map((row) => {
              const moves = movesBalance(row.kind);
              const positive = moves && row.amount > 0;
              const created = new Date(row.createdAt);

              return (
                <li key={row.id} className="credit-record-row" data-transaction-id={row.id}>
                  <div className="credit-record-summary">
                    <h3 className="text-sm font-semibold" tabIndex={-1}>{label(row.label)}</h3>
                    {Number.isFinite(created.getTime()) ? (
                      <time className="text-xs text-[var(--color-muted)]" dateTime={row.createdAt}>{date.format(created)}</time>
                    ) : (
                      <span className="text-xs text-[var(--color-muted)]">{t.status.unknown}</span>
                    )}
                    {row.supportRef && (
                      <dl>
                        <dt>{t.credits.colRun}</dt>
                        <dd><code className="mono text-xs">{row.supportRef}</code></dd>
                      </dl>
                    )}
                  </div>
                  <dl className="credit-record-values">
                    <div>
                      <dt>{t.credits.colAmount}</dt>
                      <dd
                        className="font-semibold"
                        data-activity-amount
                        style={{ color: !moves ? "var(--color-muted)" : positive ? "var(--color-ok)" : "var(--color-fg)" }}
                      >
                        {total(moves ? row.amount : Math.abs(row.amount), positive)}
                      </dd>
                    </div>
                    <div>
                      <dt>{t.credits.colBalance}</dt>
                      <dd data-activity-balance>{total(row.balanceAfter)}</dd>
                    </div>
                    <div>
                      <dt>{t.credits.colHeld}</dt>
                      <dd data-activity-held>{total(row.reservedAfter)}</dd>
                    </div>
                  </dl>
                </li>
              );
            })}
          </ul>
          {rows.length > shown && (
            <button
              type="button"
              aria-controls={listId}
              onClick={showMore}
              className="btn-quiet self-center px-5 py-2 text-sm"
            >
              {cp.showMore}
            </button>
          )}
        </>
      )}
    </section>
  );
}
