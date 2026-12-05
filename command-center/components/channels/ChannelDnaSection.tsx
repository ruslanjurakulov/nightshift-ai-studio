"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dna } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { VOICES } from "@/lib/voices";
import { channelVoiceNotices, offeredVoices, voiceRetirement } from "@/lib/voiceRetirement";
import { channelPath } from "@/lib/channels";
import {
  DNA_ASPECTS,
  DNA_FORMATS,
  DNA_LANGUAGES,
  DNA_LIMITS,
  dnaAnchor,
  dnaAspect,
  isDnaError,
  knownVoice,
  languageLabel,
  type ChannelDna,
  type DnaAspect,
  type DnaError,
  type DnaFormat,
  type DnaLanguage,
} from "@/lib/channel-dna";

/** A kit or a character as the pickers need it. */
export interface DnaChoice {
  id: string;
  name: string;
}

/**
 * One channel's DNA: its look and voice in one place (migration 0056).
 *
 * It shows what new work on the channel starts from, and — for someone who
 * may edit the channel — lets them change it. Saving calls POST
 * /api/channels/dna, which is set_channel_dna under their own session; the
 * database checks the kit and characters are this organization's. Nothing
 * here generates, prices or publishes: the Studio panel and the Run now form
 * only start from these values.
 */
export function ChannelDnaSection({
  channelId,
  dna,
  kits,
  characters,
  styleState,
  available,
  failed = false,
  canEdit,
  standardVoice,
  studioHref,
  operator = false,
}: {
  channelId: string;
  dna: ChannelDna;
  kits: DnaChoice[];
  characters: DnaChoice[];
  /** The organization's kits and characters (0047): read, not applied here, or failed. */
  styleState: "ready" | "unavailable" | "failed";
  /** 0056 is applied (set_channel_dna exists, its character rows are readable). */
  available: boolean;
  /** Its character rows could not be read: shown as unknown, and not editable
   *  (a save replaces the characters, and it must not replace them with "none"). */
  failed?: boolean;
  /** May edit this channel (presentation only: the database decides). */
  canEdit: boolean;
  /** The channel's runs read with the standard voice, not the picked narrator voice. */
  standardVoice: boolean;
  studioHref: string;
  /** Drawn as the platform operator (lib/server/owner-view): only then is Agents → Voice a screen this person can open. */
  operator?: boolean;
}) {
  const { t, fmt } = useI18n();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const uid = useId();
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<{ kind: "idle" | "saving" | "saved" } | { kind: "error"; code: DnaError }>({ kind: "idle" });
  const formRef = useRef<HTMLFormElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  // "voice": "Choose another narrator voice" opens the editor on the voice field itself, so the fix is one press away.
  const focusAfterRender = useRef<"form" | "edit" | "voice" | null>(null);

  useLayoutEffect(() => {
    const next = focusAfterRender.current;
    focusAfterRender.current = null;
    if (!next) return;
    const target = next === "edit"
      ? editRef.current
      : next === "voice"
        ? document.getElementById(`${uid}-voice`)
        : formRef.current?.querySelector<HTMLElement>("button:not(:disabled), select:not(:disabled), input:not(:disabled)");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [editing, uid]);

  useLayoutEffect(() => {
    if (state.kind === "error" && document.activeElement === saveRef.current) {
      saveRef.current?.scrollIntoView?.({ block: "center", inline: "nearest" });
    }
  }, [state.kind]);

  const [kit, setKit] = useState<string | null>(dna.styleKitId);
  const [chars, setChars] = useState<string[]>(dna.characterIds);
  const now = new Date();
  // A stored voice ElevenLabs has retired is shown as retired, never as a choice: the editor starts on "keep" (null, which
  // set_channel_dna reads as "leave it"), so Save does not send the retired id again, and the keep option names it.
  const storedRetired = voiceRetirement(dna.voiceId, now) === "retired" ? (knownVoice(dna.voiceId)?.name ?? null) : null;
  const startVoice = storedRetired ? "" : (knownVoice(dna.voiceId)?.id ?? "");
  // The runs' notice; on a channel whose runs read the standard voice this voice is the Studio's only, so it would be false.
  const notices = standardVoice ? [] : channelVoiceNotices({ elevenlabs_voice_id: dna.voiceId ?? undefined }, now);
  // "" keeps the voice as it is (a custom id the list cannot show, a retired one, or none).
  const [voice, setVoice] = useState<string>(startVoice);
  const [language, setLanguage] = useState<DnaLanguage | null>(dna.language);
  const [format, setFormat] = useState<DnaFormat | null>(dna.format);
  const [aspect, setAspect] = useState<DnaAspect | null>(dna.aspect);
  const [tone, setTone] = useState(dna.tone);

  const kitName = (id: string | null) => (id ? (kits.find((k) => k.id === id)?.name ?? t.dna.unavailableItem) : t.dna.none);
  const charName = (id: string) => {
    const c = characters.find((x) => x.id === id);
    return c ? `@${c.name}` : t.dna.unavailableItem;
  };
  const voiceName = storedRetired
    ? fmt(t.dna.retiredVoiceName, { name: storedRetired })
    : (knownVoice(dna.voiceId)?.name ?? (dna.voiceId ? t.dna.customVoice : t.dna.notSet));
  const languageText = dna.language ? languageLabel(dna.language) : dna.languageRaw || t.dna.notSet;
  const shownAspect = dnaAspect(dna);
  const styleReady = styleState === "ready";

  // Create's "change the narrator voice" link lands here (/channels#dna-…). A client-side navigation does not scroll to an anchor
  // thousands of pixels down the page, so the card does it itself: for a person who can fix the voice it opens the editor on the voice
  // field (as its own button does), for anyone else it scrolls itself into view. Also on a hash change within the page.
  const fixable = available && !failed && canEdit && !operator && notices.length > 0;
  const land = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    land.current = () => {
      if (window.location.hash !== `#${dnaAnchor(channelId)}`) return;
      if (fixable && !editing) {
        reset();
        setState({ kind: "idle" });
        focusAfterRender.current = "voice";
        setEditing(true);
      } else document.getElementById(dnaAnchor(channelId))?.scrollIntoView?.({ block: "start" });
    };
  });
  useEffect(() => {
    const go = () => land.current();
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);

  function reset() {
    setKit(dna.styleKitId);
    setChars(dna.characterIds);
    setVoice(startVoice);
    setLanguage(dna.language);
    setFormat(dna.format);
    setAspect(dna.aspect);
    setTone(dna.tone);
  }

  async function save() {
    if (state.kind === "saving") return;
    const form = formRef.current;
    setState({ kind: "saving" });
    try {
      const res = await fetch("/api/channels/dna", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel_id: channelId,
          // Kits and characters not loaded (failed read): keep what is stored.
          style_kit_id: styleReady ? kit : dna.styleKitId,
          character_ids: styleReady ? chars : dna.characterIds,
          voice_id: voice || null,
          language,
          format,
          aspect,
          tone,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      if (!res.ok) {
        setState({ kind: "error", code: isDnaError(body.error) ? body.error : "failed" });
        return;
      }
      // Only return focus when the form that is closing still owns it.
      focusAfterRender.current = form === formRef.current && form?.contains(document.activeElement) ? "edit" : null;
      setState({ kind: "saved" });
      setEditing(false);
      startTransition(() => router.refresh());
    } catch {
      setState({ kind: "error", code: "failed" });
    }
  }

  const toggleChar = (id: string) => {
    setChars((cur) => (cur.includes(id) ? cur.filter((c) => c !== id) : cur.length >= DNA_LIMITS.maxCharacters ? cur : [...cur, id]));
  };

  const legend = "g2-label";
  const status =
    state.kind === "saved" ? (
      <span className="g2-ok">{t.dna.saved}</span>
    ) : state.kind === "error" ? (
      <span className="g2-fail">{t.dna.errors[state.code]}</span>
    ) : null;

  return (
    <section
      id={dnaAnchor(channelId)}
      aria-labelledby={`${uid}-title`}
      className="g2-sub-block scroll-mt-7"
    >
      <div className="g2-sub-head">
        <h3 id={`${uid}-title`} className="g2-strong flex items-center gap-2">
          <Dna aria-hidden className="size-4 text-[var(--ns-act-ink)]" />
          {t.dna.title}
        </h3>
        {available && !failed && canEdit && !editing && (
          <button
            ref={editRef}
            type="button"
            onClick={() => {
              focusAfterRender.current = "form";
              reset();
              setState({ kind: "idle" });
              setEditing(true);
            }}
            className="btn-quiet"
          >
            {t.dna.edit}
          </button>
        )}
      </div>
      <p className="g2-note">{t.dna.hint}</p>
      {available && notices.length > 0 && (
        <div className="g2-warn">
          {notices.map((n) => (
            <p key={n.slot}>
              {fmt(n.state === "retired" ? t.voice.retireGone : t.voice.retireLeaving, { slot: t.voice.pickNarrator, name: n.name })}
            </p>
          ))}
          {/* Agents → Voice is the operator's console; a customer's place to change the narrator is this editor (set_channel_dna). */}
          {operator ? (
            <Link href={channelPath(channelId, "/agents")} className="tap-link text-[var(--color-primary)] underline">
              {t.create.flow.voiceChange}
            </Link>
          ) : canEdit && !failed ? (
            !editing && (
              <button
                type="button"
                className="tap-link self-start text-[var(--color-primary)] underline"
                data-testid="dna-voice-fix"
                onClick={() => {
                  reset();
                  setState({ kind: "idle" });
                  focusAfterRender.current = "voice";
                  setEditing(true);
                }}
              >
                {t.dna.voiceChooseAnother}
              </button>
            )
          ) : (
            <p>{t.dna.voiceAskEditor}</p>
          )}
        </div>
      )}

      {!available ? (
        <p className="g2-note">{t.dna.notEnabled}</p>
      ) : failed ? (
        <p className="g2-warn">{t.dna.readFailed}</p>
      ) : !editing ? (
        <>
          <dl className="g2-facts">
            <Field label={t.dna.style} value={kitName(dna.styleKitId)} />
            <Field
              label={t.dna.characters}
              value={dna.characterIds.length ? dna.characterIds.map(charName).join(" ") : t.dna.none}
            />
            <Field label={t.dna.voice} value={voiceName} />
            <Field label={t.dna.language} value={languageText} />
            <Field label={t.dna.format} value={dna.format ? t.dna.formats[dna.format] : t.dna.notSet} />
            <Field label={t.dna.aspect} value={shownAspect ?? t.dna.notSet} mono={Boolean(shownAspect)} />
            <div className="wide min-w-0">
              <dt>{t.dna.tone}</dt>
              <dd>{dna.tone || t.dna.notSet}</dd>
            </div>
          </dl>
          {!canEdit && <p className="g2-note">{t.dna.readOnly}</p>}
          {status && (
            <p className="text-sm" role="status">
              {status}
            </p>
          )}
        </>
      ) : (
        <form
          ref={formRef}
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {styleState === "failed" && <p className="g2-warn">{t.dna.readFailed}</p>}

          {styleReady && (
            <fieldset className="flex flex-col gap-2">
              <legend className={legend}>{t.dna.style}</legend>
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={kit === null} onClick={() => setKit(null)} className="studio-chip">
                  {t.dna.none}
                </button>
                {kits.map((k) => (
                  <button key={k.id} type="button" aria-pressed={kit === k.id} onClick={() => setKit(k.id)} className="studio-chip">
                    <span className="truncate">{k.name}</span>
                  </button>
                ))}
              </div>
              {kits.length === 0 && <EmptyHint text={t.dna.noKits} link={t.dna.makeInStudio} href={studioHref} />}
            </fieldset>
          )}

          {styleReady && (
            <fieldset className="flex flex-col gap-2">
              <legend className={legend}>
                {t.dna.characters} · {fmt(t.dna.charactersMax, { n: DNA_LIMITS.maxCharacters })}
              </legend>
              <div className="flex flex-wrap gap-2">
                {characters.map((c) => {
                  const on = chars.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={on}
                      disabled={!on && chars.length >= DNA_LIMITS.maxCharacters}
                      onClick={() => toggleChar(c.id)}
                      className="studio-chip disabled:opacity-50"
                    >
                      <span className="truncate">@{c.name}</span>
                    </button>
                  );
                })}
              </div>
              {characters.length === 0 && <EmptyHint text={t.dna.noCharacters} link={t.dna.makeInStudio} href={studioHref} />}
            </fieldset>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${uid}-voice`} className={legend}>
              {t.dna.voice}
            </label>
            <select
              id={`${uid}-voice`}
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="ns-field w-full"
              aria-describedby={[standardVoice ? `${uid}-voice-note` : "", storedRetired ? `${uid}-voice-gone` : ""].filter(Boolean).join(" ") || undefined}
            >
              {/* A retired stored voice is not a choice to keep: "" still leaves the stored id untouched on save (null to set_channel_dna),
                  but it reads as the open question it is, and the retired voice is listed as unavailable, with why. */}
              <option value="">{storedRetired ? t.dna.pickAnotherVoice : dna.voiceId ? t.dna.keepVoice : t.dna.notSet}</option>
              {storedRetired && (
                <option value="" disabled>
                  {fmt(t.dna.retiredVoiceOption, { name: storedRetired })}
                </option>
              )}
              {/* A retired Default voice is not offered again; the run refuses it (modules/voice_retirement). */}
              {offeredVoices(VOICES, now).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} — {v.style}
                  {voiceRetirement(v.id, now) === "leaving" ? ` · ${t.create.flow.voiceLeavingTag}` : ""}
                </option>
              ))}
            </select>
            {offeredVoices(VOICES, now).some((v) => voiceRetirement(v.id, now) === "leaving") && (
              <span className="g2-note">{t.create.flow.voiceLeaves}</span>
            )}
            {storedRetired && (
              <span id={`${uid}-voice-gone`} className="g2-warn">
                {fmt(t.dna.retiredVoiceOption, { name: storedRetired })}
              </span>
            )}
            {standardVoice && (
              <span id={`${uid}-voice-note`} className="g2-note">
                {t.dna.standardVoiceNote}
              </span>
            )}
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className={legend}>{t.dna.language}</legend>
            <div className="flex flex-wrap gap-2">
              {!dna.language && dna.languageRaw && (
                <button type="button" aria-pressed={language === null} onClick={() => setLanguage(null)} className="studio-chip">
                  {fmt(t.dna.keepLanguage, { value: dna.languageRaw })}
                </button>
              )}
              {DNA_LANGUAGES.map((l) => (
                <button key={l} type="button" lang={l} aria-pressed={language === l} onClick={() => setLanguage(l)} className="studio-chip">
                  {languageLabel(l)}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className={legend}>{t.dna.format}</legend>
            <div className="flex flex-wrap gap-2">
              <button type="button" aria-pressed={format === null} onClick={() => setFormat(null)} className="studio-chip">
                {t.dna.notSet}
              </button>
              {DNA_FORMATS.map((f) => (
                <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)} className="studio-chip">
                  {t.dna.formats[f]}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className={legend}>{t.dna.aspect}</legend>
            <div className="flex flex-wrap gap-2">
              <button type="button" aria-pressed={aspect === null} onClick={() => setAspect(null)} className="studio-chip">
                {t.dna.aspectFromFormat}
              </button>
              {DNA_ASPECTS.map((a) => (
                <button key={a} type="button" aria-pressed={aspect === a} onClick={() => setAspect(a)} className="studio-chip tnum">
                  {a}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${uid}-tone`} className={legend}>
              {t.dna.tone}
            </label>
            <input
              id={`${uid}-tone`}
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              maxLength={DNA_LIMITS.toneMax}
              placeholder={t.dna.tonePlaceholder}
              aria-describedby={`${uid}-tone-hint`}
              className="ns-field w-full"
            />
            <span id={`${uid}-tone-hint`} className="g2-note">
              {t.dna.toneHint}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              ref={saveRef}
              type="submit"
              aria-disabled={state.kind === "saving" || undefined}
              aria-busy={state.kind === "saving" || undefined}
              className="btn-quiet g2-save aria-disabled:opacity-50"
            >
              {state.kind === "saving" ? t.dna.saving : t.dna.save}
            </button>
            <button
              type="button"
              onClick={() => {
                focusAfterRender.current = "edit";
                setEditing(false);
                setState({ kind: "idle" });
              }}
              className="btn-sky is-quiet rounded-[var(--ns-r-key)] px-4"
            >
              {t.dna.cancel}
            </button>
          </div>
          <p className="min-h-[18px] text-sm" role="status" aria-live="polite">
            {status}
          </p>
        </form>
      )}
    </section>
  );
}

function Field({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt>{label}</dt>
      <dd className={mono ? "mono" : undefined}>{value}</dd>
    </div>
  );
}

function EmptyHint({ text, link, href }: { text: string; link: string; href: string }) {
  return (
    <span className="g2-note">
      {text}{" "}
      <Link href={href} className="g2-link">
        {link}
      </Link>
    </span>
  );
}
