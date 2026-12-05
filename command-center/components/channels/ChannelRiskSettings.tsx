"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { MAX_SPEND_CEILING_USD, effectiveSpendCeiling, flagIsOn, formatUsd, parseSpendCeiling } from "@/lib/channelRisk";
import { patchChannelAgentConfig, type AgentConfigPatch } from "@/lib/channelPatch";
import type { ChannelAgentConfig } from "@/lib/types";

type Notice =
  | { kind: "saved" }
  | { kind: "failed"; detail: string }
  | { kind: "notStored" }
  | { kind: "adminOnly" }
  | { kind: "unavailable" }
  | null;

/**
 * Three channel settings that only hold things back or switch an extra off. Each is sent as a one-key patch to the database
 * function patch_channel_agent_config (migration 0119), which merges it into agent_config in a single statement: two writers at
 * once cannot lose each other's keys, which the old read-the-object, merge, write-it-back could (and the page no longer reads
 * the config to write it). `pinned_comment` and `watch_next` are plain editor switches.
 *
 * The limit is editor-level in ONE direction, and the DATABASE enforces it (channels_config_guard, migration 0119): an editor may
 * set a limit where none is in force and may lower one; raising or removing a limit that is in force is an administrator's,
 * for this page and for a script holding an editor's session alike. The page does not pre-judge it from the value it was drawn
 * with (that may be stale): it sends the write and words the database's refusal (hint spend_ceiling_lock) in the person's
 * language. `canRaise` only decides whether "Remove limit" is offered.
 *
 * The limit is saved only as a plain amount above 0 (lib/channelRisk.ts): the worker reads 0, a negative or a number it cannot
 * parse as "no limit", so the page refuses those and says why instead of showing a limit that is not enforced. The shown limit
 * is what the worker enforces for the stored value, not the stored text.
 */
export function ChannelRiskSettings({
  channelId,
  agent,
  canEdit,
  canRaise,
}: {
  channelId: string;
  agent: ChannelAgentConfig | null | undefined;
  /** May the caller write the channel at all (an editor of its organization)? */
  canEdit: boolean;
  /** May the caller raise or remove a limit that is already set (an administrator)? Only decides whether "Remove limit" is offered. */
  canRaise: boolean;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const uid = useId();
  const r = t.channelRisk;

  const storedCeiling = effectiveSpendCeiling(agent?.spend_ceiling_usd);
  const storedPinned = flagIsOn(agent?.pinned_comment);
  const storedWatch = flagIsOn(agent?.watch_next);
  const [ceiling, setCeiling] = useState<number | null>(storedCeiling);
  const [typed, setTyped] = useState(storedCeiling === null ? "" : String(storedCeiling));
  const [pinned, setPinned] = useState(storedPinned);
  const [watch, setWatch] = useState(storedWatch);
  // Follow the stored values: after a refresh, or another administrator's change, the page shows what is stored now. Compared
  // by value, so an unrelated re-render does not touch what the person is typing.
  const [seen, setSeen] = useState({ storedCeiling, storedPinned, storedWatch });
  if (seen.storedCeiling !== storedCeiling || seen.storedPinned !== storedPinned || seen.storedWatch !== storedWatch) {
    setSeen({ storedCeiling, storedPinned, storedWatch });
    setCeiling(storedCeiling);
    setTyped(storedCeiling === null ? "" : String(storedCeiling));
    setPinned(storedPinned);
    setWatch(storedWatch);
  }
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /** Sends one patch. Returns whether it was stored; the database's answer, not the page's guess, is what is shown. */
  async function write(patch: AgentConfigPatch): Promise<boolean> {
    const supabase = createClient();
    if (!supabase) return false;
    setBusy(true);
    setNotice(null);
    const res = await patchChannelAgentConfig(supabase, channelId, patch);
    setBusy(false);
    if (!res.ok) {
      setNotice(
        res.reason === "spendLock"
          ? { kind: "adminOnly" }
          : res.reason === "notWritable"
            ? { kind: "notStored" }
            : res.reason === "unavailable"
              ? { kind: "unavailable" }
              : { kind: "failed", detail: res.message },
      );
      return false;
    }
    setNotice({ kind: "saved" });
    startTransition(() => router.refresh());
    return true;
  }

  async function saveCeiling(raw: string) {
    if (busy || !canEdit) return;
    const parsed = parseSpendCeiling(raw);
    if (!parsed.ok) {
      setProblem(
        parsed.reason === "not_positive"
          ? r.ceilingNotPositive
          : parsed.reason === "too_large"
            ? fmt(r.ceilingTooLarge, { max: formatUsd(MAX_SPEND_CEILING_USD) })
            : r.ceilingInvalid,
      );
      return;
    }
    setProblem(null);
    // null removes the key (no limit); the database refuses it, and any raise, for someone who may not.
    const done = await write({ spend_ceiling_usd: parsed.value });
    if (done) {
      setCeiling(parsed.value);
      setTyped(parsed.value === null ? "" : String(parsed.value));
    }
  }

  async function toggle(key: "pinned_comment" | "watch_next") {
    if (busy || !canEdit) return;
    const next = !(key === "pinned_comment" ? pinned : watch);
    if (await write({ [key]: next })) {
      if (key === "pinned_comment") setPinned(next);
      else setWatch(next);
    }
  }

  const disabled = busy || pending || !canEdit;
  const noAccess = canEdit ? undefined : r.noAccess;
  const ceilingId = `${uid}-ceiling`;

  return (
    <div className="g2-sub-block" aria-labelledby={`${uid}-title`}>
      <div className="g2-sub-head">
        <h3 id={`${uid}-title`} className="g2-label">
          {r.title}
        </h3>
      </div>

      <form
        className="flex flex-col gap-1.5 pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          void saveCeiling(typed);
        }}
      >
        <label htmlFor={ceilingId} className="g2-strong">
          {r.ceilingLabel}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id={ceilingId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={typed}
            placeholder={r.ceilingPlaceholder}
            disabled={disabled}
            title={noAccess}
            onChange={(e) => {
              setTyped(e.target.value);
              setProblem(null);
            }}
            aria-invalid={problem ? true : undefined}
            aria-describedby={`${ceilingId}-hint`}
            className="ns-field tnum w-40 min-w-0 max-w-full"
          />
          <button type="submit" disabled={disabled} title={noAccess} className="btn-quiet disabled:opacity-50">
            {r.ceilingSave}
          </button>
          {ceiling !== null && (
            <button
              type="button"
              disabled={disabled || !canRaise}
              title={noAccess ?? (canRaise ? undefined : r.ceilingAdminOnly)}
              onClick={() => void saveCeiling("")}
              className="btn-quiet disabled:opacity-50"
            >
              {r.ceilingRemove}
            </button>
          )}
        </div>
        <span id={`${ceilingId}-hint`} className="g2-note">
          {r.ceilingHint}
        </span>
        <span className="g2-note tnum">
          {ceiling === null ? r.ceilingNone : fmt(r.ceilingNow, { amount: formatUsd(ceiling) })}
        </span>
        {problem && (
          <p className="g2-fail" role="alert">
            {problem}
          </p>
        )}
      </form>

      <Switch
        id={`${uid}-pinned`}
        label={r.pinnedLabel}
        hint={pinned ? r.pinnedOnHint : r.pinnedOffHint}
        on={pinned}
        word={pinned ? r.on : r.off}
        onClick={() => void toggle("pinned_comment")}
        disabled={disabled}
        title={noAccess}
      />
      <Switch
        id={`${uid}-watch`}
        label={r.watchLabel}
        hint={watch ? r.watchOnHint : r.watchOffHint}
        on={watch}
        word={watch ? r.on : r.off}
        onClick={() => void toggle("watch_next")}
        disabled={disabled}
        title={noAccess}
      />

      <div className="pt-2" role="status" aria-live="polite">
        {busy && <span className="g2-note">{r.saving}</span>}
        {!busy && notice?.kind === "saved" && <span className="g2-ok">{r.saved}</span>}
      </div>
      {notice?.kind === "notStored" && (
        <p className="g2-fail" role="alert">
          {r.notStored}
        </p>
      )}
      {notice?.kind === "unavailable" && (
        <p className="g2-fail" role="alert">
          {r.unavailable}
        </p>
      )}
      {notice?.kind === "adminOnly" && (
        <p className="g2-fail" role="alert">
          {r.ceilingAdminOnly}
        </p>
      )}
      {notice?.kind === "failed" && (
        <p className="g2-fail tnum" role="alert">
          {r.saveFailed} {notice.detail}
        </p>
      )}
    </div>
  );
}

function Switch({
  id,
  label,
  hint,
  on,
  word,
  onClick,
  disabled,
  title,
}: {
  id: string;
  label: string;
  hint: string;
  on: boolean;
  word: string;
  onClick: () => void;
  disabled: boolean;
  title?: string;
}) {
  return (
    <div className="g2-switchrow">
      <div className="min-w-0 flex-1" style={{ flexBasis: "16rem" }}>
        <div id={`${id}-label`} className="g2-strong">
          {label}
        </div>
        <p className="g2-note mt-1">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-word`}
        onClick={onClick}
        disabled={disabled}
        title={title}
        className="g2-switch"
      >
        <span aria-hidden className="g2-switch-track">
          <span className="g2-switch-thumb" />
        </span>
        <span id={`${id}-word`} className="g2-switch-word">
          {word}
        </span>
      </button>
    </div>
  );
}
