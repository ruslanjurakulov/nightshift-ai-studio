"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Inbox } from "lucide-react";
import { PriceButton } from "@/components/ui/PriceButton";
import { Chip, ChipRow } from "@/components/ui/Chip";
import { StatusLamp, type LampTone } from "@/components/ui/StatusLamp";
import { EmptyState } from "@/components/ui";
import { useI18n } from "@/lib/i18n/context";
import { appendExtraOff, creditUnit } from "@/lib/credits";
import {
  FILTERS,
  INBOX_LIMITS,
  RETRYABLE,
  cardState,
  cleanReply,
  failureText,
  heldText,
  inboxErrorText,
  isActive,
  matchesFilter,
  newIdempotencyKey,
  type Filter,
  type InboxItem,
} from "@/lib/comment-inbox";

export interface InboxPrice {
  /** "priced" shows the price on the button; "included" is priced at 0; "unpriced" and "failed" switch drafting off. */
  state: "priced" | "included" | "unpriced" | "failed";
  credits: number | null;
}

/** The states that are a run state wear a lamp; an open or held comment shows its category as a word. */
const STATE_LAMP: Partial<Record<ReturnType<typeof cardState>, LampTone>> = {
  dismissed: "idle",
  posted: "ok",
  posting: "run",
  post_failed: "fail",
  writing: "run",
  ready: "warn",
  draft_failed: "fail",
};

const BUSY_CONTROL = "aria-disabled:opacity-50 aria-disabled:focus-visible:opacity-100";

type Answer = { ok: boolean; status: number; body: Record<string, unknown> };

async function call(url: string, method: string, body?: Record<string, unknown>): Promise<Answer> {
  try {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, body: json };
  } catch {
    return { ok: false, status: 0, body: { error: "network" } };
  }
}

/**
 * The comment inbox (migration 0081): the channel's comments, a drafted reply a
 * person can ask for (one priced press), edit, discard or approve.
 *
 * Every comment, author and reply is audience-controlled text: it is only ever
 * rendered as a text node (React escapes it; nothing here injects markup),
 * with `dir="auto"` and wrapping, never as a link or markup. Nothing here posts
 * anything: "Approve and post" files an approval of the exact text on screen
 * (POST /api/inbox/drafts/<id>/approve) and the worker posts it a moment later.
 * The buttons only reflect what the database allows; it refuses the rest.
 */
export function CommentInbox({
  items,
  channelNames,
  videoTitles,
  price,
  canAct,
}: {
  items: InboxItem[];
  channelNames: Record<string, string>;
  videoTitles: Record<string, string>;
  price: InboxPrice;
  /** May ask for, edit and approve replies (presentation only: the database decides). */
  canAct: boolean;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [filter, setFilter] = useState<Filter>("all");
  const inbox = useRef<HTMLDivElement>(null);
  const focusedRemoval = useRef<HTMLElement | null>(null);
  const recordRemoval = useCallback((card: HTMLElement) => {
    if (card.contains(document.activeElement)) focusedRemoval.current = card;
  }, []);
  const active = isActive(items);

  useLayoutEffect(() => {
    const removed = focusedRemoval.current;
    focusedRemoval.current = null;
    if (removed && !removed.isConnected && document.activeElement === document.body) {
      inbox.current?.querySelector<HTMLButtonElement>(`button[data-inbox-filter="${filter}"]`)?.focus();
    }
  }, [filter, items]);

  // While the worker is drafting or posting, look again every few seconds.
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") startTransition(() => router.refresh());
    }, 5000);
    return () => clearInterval(id);
  }, [active, router]);

  const shown = items.filter((it) => matchesFilter(it, filter));
  const refresh = () => startTransition(() => router.refresh());

  // The one lit desk: the first reply that is written and waits for the person's approval.
  const deskId = shown.find((it) => cardState(it) === "ready")?.comment.id ?? null;

  return (
    <div ref={inbox} className="flex flex-col gap-5">
      <ChipRow label={t.inbox.filtersLabel} wrap className="g3-chips">
        {FILTERS.map((f) => (
          <Chip key={f} pressed={filter === f} data-inbox-filter={f} onClick={() => setFilter(f)}>
            {t.inbox.filters[f]}
          </Chip>
        ))}
      </ChipRow>
      {!canAct && <p className="g3-sub">{t.inbox.readOnly}</p>}
      {price.state === "unpriced" && <p className="text-sm text-[var(--color-warn)]">{t.inbox.unpriced}</p>}
      {price.state === "failed" && <p className="text-sm text-[var(--color-warn)]">{t.inbox.readFailed}</p>}
      {shown.length === 0 ? (
        <EmptyState icon={Inbox}>{items.length === 0 ? t.inbox.empty : t.inbox.emptyFiltered}</EmptyState>
      ) : (
        <ul className="g3-comments">
          {shown.map((item, i) => (
            <li key={item.comment.id}>
              <Card
                item={item}
                index={i}
                desk={item.comment.id === deskId}
                channelName={channelNames[item.comment.channelId] ?? item.comment.channelId}
                videoTitle={videoTitles[item.comment.videoId] ?? null}
                price={price}
                canAct={canAct}
                refresh={refresh}
                onRemoval={recordRemoval}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Card({
  item,
  index,
  desk,
  channelName,
  videoTitle,
  price,
  canAct,
  refresh,
  onRemoval,
}: {
  item: InboxItem;
  index: number;
  desk: boolean;
  channelName: string;
  videoTitle: string | null;
  price: InboxPrice;
  canAct: boolean;
  refresh: () => void;
  onRemoval: (card: HTMLElement) => void;
}) {
  const { t, fmt, locale } = useI18n();
  const uid = useId();
  const { comment, draft, intent, post } = item;
  const state = cardState(item);
  const [busy, setBusy] = useState<null | "ask" | "save" | "approve" | "discard" | "dismiss" | "retry">(null);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  const [text, setText] = useState(draft?.body ?? "");
  const [confirming, setConfirming] = useState(false);
  const article = useRef<HTMLElement>(null);
  const reply = useRef<HTMLTextAreaElement>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const moveApprovalFocus = useRef(false);
  const key = useRef<string | null>(null);
  const actionPending = busy !== null || undefined;

  useLayoutEffect(() => {
    const card = article.current;
    // The parent can return focus to the active filter before painting if the
    // updated comment no longer belongs in that view.
    return () => {
      if (card) onRemoval(card);
    };
  }, [onRemoval]);

  // A new draft (or an edit made elsewhere) replaces what the box holds.
  const draftId = draft?.id ?? null;
  const draftBody = draft?.body ?? "";
  useEffect(() => {
    setText(draftBody);
    setConfirming(false);
  }, [draftId, draftBody]);

  useEffect(() => {
    if (!moveApprovalFocus.current) return;
    moveApprovalFocus.current = false;
    if (document.activeElement === document.body) {
      (confirming ? cancelButton.current : approveButton.current)?.focus();
    }
  }, [confirming]);

  function changeConfirmation(show: boolean) {
    if (busy) return;
    moveApprovalFocus.current = true;
    setConfirming(show);
  }

  const fail = (a: Answer) =>
    setMessage({ tone: "fail", text: a.status === 0 ? t.inbox.errors.network : appendExtraOff(inboxErrorText(a.body, t.inbox), a.body, t) });

  function refreshAfterAction(source: HTMLButtonElement) {
    if (document.activeElement === source) article.current?.focus();
    refresh();
  }

  async function ask(source: HTMLButtonElement) {
    if (busy || price.state === "unpriced" || price.state === "failed") return;
    setBusy("ask");
    setMessage(null);
    // One key per intended press: a dropped connection retried sends the same key.
    key.current ??= newIdempotencyKey();
    const a = await call(`/api/inbox/comments/${comment.id}/draft`, "POST", {
      // "included" (priced at 0, or the operator's own organization) carries no figure: the
      // database holds nothing there, and a price set since then is refused (price_required).
      max_credits: price.state === "priced" ? price.credits : null,
      idempotency_key: key.current,
    });
    setBusy(null);
    if (a.status !== 0) key.current = null;
    if (!a.ok) return fail(a);
    refreshAfterAction(source);
  }

  async function save(source: HTMLButtonElement) {
    if (busy || !draft) return;
    setBusy("save");
    setMessage(null);
    const a = await call(`/api/inbox/drafts/${draft.id}`, "PATCH", { body: cleanReply(text) });
    setBusy(null);
    if (!a.ok) return fail(a);
    if (document.activeElement === source) reply.current?.focus();
    setMessage({ tone: "ok", text: t.inbox.reply.saved });
    refresh();
  }

  async function approve(source: HTMLButtonElement) {
    if (busy || !draft) return;
    setBusy("approve");
    setMessage(null);
    // The exact text on screen is what is approved.
    const a = await call(`/api/inbox/drafts/${draft.id}/approve`, "POST", { body: cleanReply(text) });
    setBusy(null);
    if (!a.ok) return fail(a);
    setConfirming(false);
    refreshAfterAction(source);
  }

  async function discard(source: HTMLButtonElement) {
    if (busy || !draft) return;
    setBusy("discard");
    setMessage(null);
    const a = await call(`/api/inbox/drafts/${draft.id}`, "DELETE");
    setBusy(null);
    if (!a.ok) return fail(a);
    refreshAfterAction(source);
  }

  async function dismiss(source: HTMLButtonElement, dismissed: boolean) {
    if (busy) return;
    setBusy("dismiss");
    setMessage(null);
    const a = await call(`/api/inbox/comments/${comment.id}/dismiss`, "POST", { dismissed });
    setBusy(null);
    if (!a.ok) return fail(a);
    refreshAfterAction(source);
  }

  async function retry(source: HTMLButtonElement) {
    if (busy || !post) return;
    setBusy("retry");
    setMessage(null);
    const a = await call(`/api/inbox/posts/${post.id}/retry`, "POST");
    setBusy(null);
    if (!a.ok) return fail(a);
    refreshAfterAction(source);
  }

  const label = "text-sm text-[var(--color-muted)]";
  const stateLabel: Record<typeof state, string> = {
    dismissed: t.inbox.states.dismissed,
    posted: t.inbox.states.posted,
    posting: t.inbox.states.posting,
    post_failed: t.inbox.states.postFailed,
    held: comment.category === null ? t.inbox.categories.unclassified : t.inbox.categories[comment.category],
    writing: t.inbox.states.writing,
    ready: t.inbox.states.ready,
    draft_failed: t.inbox.states.draftFailed,
    open: comment.category ? t.inbox.categories[comment.category] : t.inbox.categories.unclassified,
  };
  const clean = cleanReply(text);
  const canDraft = canAct && (price.state === "priced" || price.state === "included");
  const date = comment.publishedAt ? comment.publishedAt.slice(0, 10) : null;

  return (
    <article ref={article} tabIndex={-1} aria-labelledby={`${uid}-who`} className={`g3-comment${desk ? " ns-desk" : ""}`} data-state={state}>
      <header className="g3-comment-head">
        <span className="g3-edge-no" aria-hidden>
          {String(index + 1).padStart(2, "0")}
        </span>
        <div className="min-w-0">
          <h3 id={`${uid}-who`} dir="auto" className="m-0 text-base font-medium text-[var(--color-fg)] [overflow-wrap:anywhere]">
            {comment.author ?? t.inbox.unknownAuthor}
          </h3>
          <p className="m-0 text-sm text-[var(--color-muted)] [overflow-wrap:anywhere]">
            {channelName}
            {videoTitle ? ` · ${fmt(t.inbox.onVideo, { video: videoTitle })}` : ""}
            {date ? " · " : ""}
            {date && <time dateTime={comment.publishedAt ?? undefined}>{date}</time>}
          </p>
        </div>
        {STATE_LAMP[state] ? (
          <StatusLamp tone={STATE_LAMP[state] as LampTone} label={stateLabel[state]} live={state === "posting" || state === "writing"} />
        ) : (
          <span className="g3-category" data-state={state}>
            {stateLabel[state]}
          </span>
        )}
      </header>

      <p dir="auto" className="g3-comment-body whitespace-pre-wrap text-base leading-relaxed text-[var(--color-fg)] [overflow-wrap:anywhere]">
        {comment.body}
      </p>

      {state === "held" && item.held && <p className="mt-2 text-sm text-[var(--color-muted)]">{heldText(item.held, t.inbox)}</p>}

      {state === "writing" && (
        <p role="status" className="mt-3 text-sm text-[var(--color-muted)]">
          {t.inbox.draft.writing}
        </p>
      )}

      {state === "draft_failed" && <p className="mt-3 text-sm text-[var(--color-muted)]">{t.inbox.draft.failed}</p>}

      {state === "ready" && draft && (
        <div className="mt-3 flex flex-col gap-2">
          <label htmlFor={`${uid}-reply`} className={label}>
            {t.inbox.reply.label}
            {draft.edited ? ` · ${t.inbox.reply.edited}` : ""}
          </label>
          <textarea
            ref={reply}
            id={`${uid}-reply`}
            dir="auto"
            value={text}
            maxLength={INBOX_LIMITS.replyMax}
            rows={4}
            disabled={!canAct}
            readOnly={busy !== null}
            onChange={(e) => {
              setText(e.target.value);
              setConfirming(false);
            }}
            className="g3-textarea w-full"
          />
          <p className="m-0 text-sm text-[var(--color-muted)]">{fmt(t.inbox.reply.counter, { n: clean.length, max: INBOX_LIMITS.replyMax })}</p>
          {canAct &&
            (confirming ? (
              <div
                className="g3-confirm"
                role="group"
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || busy) return;
                  event.stopPropagation();
                  changeConfirmation(false);
                }}
              >
                <p id={`${uid}-approval-note`} className="m-0 text-sm text-[var(--color-fg)]">{fmt(t.inbox.reply.approveNote, { channel: channelName })}</p>
                <p dir="auto" data-testid="exact-text" className="m-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
                  {clean}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!clean}
                    aria-disabled={actionPending}
                    aria-describedby={`${uid}-approval-note`}
                    onClick={(event) => void approve(event.currentTarget)}
                    className={`btn-sky is-solid pill min-h-[44px] px-5 py-2 text-sm ${BUSY_CONTROL}`}
                  >
                    {busy === "approve" ? t.inbox.reply.approving : t.inbox.reply.approve}
                  </button>
                  <button
                    ref={cancelButton}
                    type="button"
                    aria-disabled={actionPending}
                    aria-describedby={`${uid}-approval-note`}
                    onClick={() => changeConfirmation(false)}
                    className={`btn-sky ghost pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}
                  >
                    {t.inbox.reply.cancel}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  ref={approveButton}
                  type="button"
                  disabled={!clean}
                  aria-disabled={actionPending}
                  onClick={() => changeConfirmation(true)}
                  className={`btn-sky pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}
                >
                  {t.inbox.reply.approve}
                </button>
                <button
                  type="button"
                  disabled={!clean || clean === draftBody}
                  aria-disabled={actionPending}
                  onClick={(event) => void save(event.currentTarget)}
                  className={`btn-sky ghost pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}
                >
                  {busy === "save" ? t.inbox.reply.saving : t.inbox.reply.save}
                </button>
                <button type="button" aria-disabled={actionPending} onClick={(event) => void discard(event.currentTarget)} className={`btn-sky ghost pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}>
                  {t.inbox.reply.discard}
                </button>
              </div>
            ))}
        </div>
      )}

      {(state === "posting" || state === "post_failed" || state === "posted") && intent && (
        <div className="mt-3 flex flex-col gap-1 border-t border-[var(--color-border)] pt-2">
          <span className={label}>{t.inbox.posted.text}</span>
          <p dir="auto" className="m-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
            {intent.body}
          </p>
          {intent.approvedBy && <p className="m-0 text-sm text-[var(--color-muted)] [overflow-wrap:anywhere]">{fmt(t.inbox.posted.approvedBy, { who: intent.approvedBy })}</p>}
          <p role="status" className="m-0 text-sm text-[var(--color-muted)]">
            {state === "posted" ? t.inbox.posted.done : state === "posting" ? (post?.waitReason === "quota" ? t.inbox.posted.waitingQuota : t.inbox.posted.waiting) : `${t.inbox.posted.notPosted} ${failureText(post?.errorCode ?? null, t.inbox)}`}
          </p>
        </div>
      )}

      {message && (
        <p role={message.tone === "ok" ? "status" : "alert"} className={`mt-2 text-sm ${message.tone === "ok" ? "text-[var(--color-ok)]" : "text-[var(--color-fail)]"}`}>
          {message.text}
        </p>
      )}

      {canAct && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {(state === "open" || state === "draft_failed") && canDraft &&
            (price.state === "priced" && price.credits !== null ? (
              <PriceButton
                size="md"
                label={state === "draft_failed" ? t.inbox.draft.askAgain : t.inbox.draft.ask}
                credits={price.credits}
                unit={creditUnit(price.credits, locale, t.shell.creditUnit)}
                locale={locale}
                aria-disabled={actionPending}
                className={BUSY_CONTROL}
                onClick={(event) => void ask(event.currentTarget)}
              />
            ) : (
              <button type="button" aria-disabled={actionPending} onClick={(event) => void ask(event.currentTarget)} className={`btn-sky pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}>
                {busy === "ask" ? t.inbox.draft.asking : state === "draft_failed" ? t.inbox.draft.askAgain : t.inbox.draft.askIncluded}
              </button>
            ))}
          {state === "post_failed" && post?.errorCode && (RETRYABLE as readonly string[]).includes(post.errorCode) && (
            <button type="button" aria-disabled={actionPending} onClick={(event) => void retry(event.currentTarget)} className={`btn-sky pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}>
              {t.inbox.posted.retry}
            </button>
          )}
          {(state === "open" || state === "held" || state === "draft_failed" || state === "post_failed") && (
            <button type="button" aria-disabled={actionPending} onClick={(event) => void dismiss(event.currentTarget, true)} className={`btn-sky ghost pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}>
              {t.inbox.dismiss}
            </button>
          )}
          {state === "dismissed" && (
            <button type="button" aria-disabled={actionPending} onClick={(event) => void dismiss(event.currentTarget, false)} className={`btn-sky ghost pill min-h-[44px] px-4 py-2 text-sm ${BUSY_CONTROL}`}>
              {t.inbox.restore}
            </button>
          )}
        </div>
      )}
      {(state === "open" || state === "draft_failed") && canDraft && price.state === "priced" && (
        <p className="mt-2 text-sm text-[var(--color-muted)]">{t.inbox.draft.note}</p>
      )}
    </article>
  );
}
