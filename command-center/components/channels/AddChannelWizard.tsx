"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { ChannelMark } from "@/components/channels/ChannelMark";
import { operatorFailureText } from "@/lib/setup-errors";
import { postOperator } from "@/lib/operator-post";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { fmt } from "@/lib/i18n";
import type { ChannelRow } from "@/lib/types";
import { isValidChannelId, slugifyChannelId } from "@/lib/channels";
import { voiceOwners } from "@/lib/channel-voices";
import { defaultVoice, voiceRetirement } from "@/lib/voiceRetirement";
import { secretRefSuffix } from "@/lib/secret-ref";

/**
 * Guided channel creation.
 *
 * Three things are deliberate:
 *
 * 1. **The channel is created PAUSED**, always, with no option here to create
 *    it active. Creating a channel must never start publishing; activating is a
 *    separate, explicit act on the Channels page once YouTube is connected.
 * 2. **Keys are forwarded, not stored.** The API keys step writes straight into
 *    the bot repository's GitHub Actions secrets through a server route: the
 *    value is sealed to the repo's public key, PUT to GitHub, and dropped. It
 *    is never part of the Supabase insert, never in an event, never logged, and
 *    the field is cleared the moment GitHub accepts it. Nothing about a key is
 *    readable from this dashboard afterwards — not even its length.
 * 3. **The channel cannot be created until YouTube confirms it.** The Data API
 *    key the operator just typed is used for one read of channels.list, which
 *    proves both halves at once: the key works, and the id or handle names a
 *    real channel. The avatar and counts that come back are public facts, and
 *    they are what tells the operator they opened the right channel.
 *
 *    This used to be optional, and that is how a channel came to exist whose
 *    entire contents were a typed name, a typed niche and a guessed voice id.
 *    Confirmation is now the gate: no proof, no row. The same rule is enforced
 *    in the database (migration 0005) and in the scheduler, because a rule that
 *    lives only in a form is a rule until someone uses the API.
 * 4. **Each channel gets its own ElevenLabs voice.** The voice is picked from
 *    the account's real voice list rather than typed, and a voice another
 *    channel already uses cannot be chosen — two channels in one voice sound
 *    like one channel with two names.
 *
 * The write is the `create_channel` function (migration 0086) and nothing else:
 * the table itself takes no insert from the browser. No data table is writable
 * from here.
 */

// The voice step sits *after* keys on purpose: picking from the account's real
// voice list needs the ElevenLabs key, and asking for a voice id before the key
// is what made a free-text field the only possible design.
const STEPS = [
  "identity",
  "niche",
  "content",
  "visual",
  "schedule",
  "keys",
  "voice",
  "connect",
  "activate",
] as const;

type Step = (typeof STEPS)[number];

type Voice = {
  voiceId: string;
  name: string;
  category: string;
  previewUrl: string;
  labels: string;
};

type ChannelInfo = {
  channelId: string;
  title: string;
  customUrl: string;
  description: string;
  country: string;
  publishedAt: string;
  thumbnail: string;
  subscribers: string | null;
  videos: string | null;
  views: string | null;
};

/**
 * `orgId` is the organization the new channel belongs to — the current one,
 * resolved on the server (create_channel, migration 0086, needs it). `initialNiche` / `initialLanguage` are what the
 * person answered on /welcome: a starting value for the form, nothing more.
 */
export function AddChannelWizard({
  orgId = null,
  canConfirm = false,
  initialNiche = null,
  initialLanguage = null,
  keyNames,
  youtubeNames,
}: {
  /** The GitHub secret names of the three vendor keys this wizard can save, from the page (lib/providers.ts is server-only: no
   *  secret name may sit in a static chunk). Shown under each field and used as the key of the save. Null for anyone but the
   *  platform operator: only the operator can write a secret (/api/setup/secrets), so the three fields are not drawn. */
  keyNames: { gemini: string; pexels: string; eleven: string } | null;
  /** The YouTube secrets' names (lib/server/github-secrets.ts), for every viewer: the Data API key field also verifies the
   *  channel (/api/setup/youtube), which a customer can do, and the client-secret field shows its name as the hint. */
  youtubeNames: {
    dataKey: string;
    clientSecret: string;
    channelId: string;
    /** The per-channel token secret's prefix (CHANNEL_TOKEN_SECRET_PREFIX): with the typed ref, the name the token is saved
     *  under. The platform operator's only (the page passes it after isOperator(); /api/setup/secrets lets no one else write
     *  it): absent, the wizard draws no token field and points to the Channels page, where a customer connects YouTube. */
    tokenPrefix?: string | null;
  };
  orgId?: string | null;
  /** The caller administers the operator's own organization: the database then
   *  stamps the confirmation from this lookup (migration 0086). */
  canConfirm?: boolean;
  initialNiche?: string | null;
  initialLanguage?: string | null;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const path = useChannelPath();

  const [step, setStep] = useState(0);
  const currentStep = useRef<HTMLLIElement>(null);
  const focusStep = useRef(false);
  const hourErrorId = useId();
  const [name, setName] = useState("");
  const [channelId, setChannelId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [niche, setNiche] = useState(initialNiche ?? "");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [nicheRules, setNicheRules] = useState("");
  const [language, setLanguage] = useState(initialLanguage ?? "English");
  const [duration, setDuration] = useState(300);
  const [ttsProvider, setTtsProvider] = useState("edge");
  const [edgeVoice, setEdgeVoice] = useState("en-US-ChristopherNeural");
  const [elevenVoice, setElevenVoice] = useState("");
  const [visualStyle, setVisualStyle] = useState("");
  const [competitors, setCompetitors] = useState("");
  const [hour, setHour] = useState<number | "">(15);
  const [scheduleEnabled, setScheduleEnabled] = useState(true);
  const [credentialRef, setCredentialRef] = useState("");
  const [youtubeChannelId, setYoutubeChannelId] = useState("");
  const [handle, setHandle] = useState("");

  // Secret values. These live in component state for as long as it takes to
  // hand them to GitHub, and are cleared the moment GitHub accepts them.
  const [geminiKey, setGeminiKey] = useState("");
  const [pexelsKey, setPexelsKey] = useState("");
  const [elevenKey, setElevenKey] = useState("");
  const [ytDataKey, setYtDataKey] = useState("");
  const [clientSecretJson, setClientSecretJson] = useState("");
  const [tokenJson, setTokenJson] = useState("");

  const [ghRepo, setGhRepo] = useState<string | null>(null);
  const [ghConfigured, setGhConfigured] = useState<boolean | null>(null);

  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [info, setInfo] = useState<ChannelInfo | null>(null);
  const verification = useRef(0);

  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [voicesBusy, setVoicesBusy] = useState(false);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  // voice id -> the channel already narrating in it. Read from the registry so
  // the picker can refuse a collision instead of the database doing it later.
  const [takenVoices, setTakenVoices] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pushed, setPushed] = useState<{ name: string; result: string }[] | null>(null);
  const [created, setCreated] = useState(false);

  const effectiveId = idTouched ? channelId : slugifyChannelId(name);
  const idValid = isValidChannelId(effectiveId);
  const tokenPrefix = youtubeNames.tokenPrefix ?? null;
  const secret = useMemo(
    () => (tokenPrefix ? tokenPrefix + secretRefSuffix(credentialRef || effectiveId || "channel") : null),
    [credentialRef, effectiveId, tokenPrefix],
  );

  // Ask the server whether forwarding is wired up at all, so the keys step can
  // say what is missing instead of failing at the last click.
  useEffect(() => {
    let alive = true;
    fetch("/api/setup/secrets")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d) return;
        setGhConfigured(Boolean(d.configured));
        setGhRepo(d.repo || null);
      })
      .catch(() => {
        if (alive) setGhConfigured(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Which ElevenLabs voices are spoken for. Read once: the picker greys them
  // out, so a collision is impossible to select rather than rejected on save.
  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    if (!supabase) return;
    supabase
      .from("channels")
      .select("channel_id,name,agent_config")
      .then(({ data }) => {
        if (!alive || !data) return;
        setTakenVoices(voiceOwners(data as ChannelRow[]));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!focusStep.current) return;
    focusStep.current = false;
    currentStep.current?.focus();
  }, [step]);

  const current: Step = STEPS[step];
  const hourValid = hour === "" || (Number.isInteger(hour) && hour >= 0 && hour <= 23);
  const canVerify = Boolean(ytDataKey.trim() && (youtubeChannelId.trim() || handle.trim()));
  const voiceTakenBy = elevenVoice ? takenVoices[elevenVoice] : undefined;
  // ElevenLabs retires its Default voices after 31 Dec 2026 (lib/voiceRetirement). One that is retired is not offered, and
  // a channel is never created on one: its first run would stop at preflight. A leaving one is offered with the date.
  const now = new Date();
  const voiceState = ttsProvider === "elevenlabs" && elevenVoice ? voiceRetirement(elevenVoice, now) : null;
  // An ElevenLabs channel needs a voice that exists, that nobody else uses, and that ElevenLabs has not retired.
  const voiceReady =
    ttsProvider !== "elevenlabs" || (Boolean(elevenVoice) && !voiceTakenBy && voiceState !== "retired");
  // Nothing past "connect" is reachable without proof, so the Create button at
  // the end can never be pressed on an unconfirmed channel.
  const stepRequirements: Partial<Record<Step, boolean>> = {
    identity: Boolean(name.trim()) && idValid,
    schedule: hourValid,
    voice: voiceReady,
    connect: Boolean(info),
  };
  const canAdvance = stepRequirements[current] ?? true;

  function goToStep(index: number) {
    focusStep.current = true;
    setStep(index);
  }

  function invalidateVerification() {
    verification.current += 1;
    setInfo(null);
    setVerifyError(null);
    setVerifyBusy(false);
  }

  /** The secrets the operator actually filled in, keyed by their GitHub name. */
  function pendingSecrets(): Record<string, string> {
    const out: Record<string, string> = {};
    if (keyNames && geminiKey.trim()) out[keyNames.gemini] = geminiKey.trim();
    if (keyNames && pexelsKey.trim()) out[keyNames.pexels] = pexelsKey.trim();
    if (keyNames && elevenKey.trim()) out[keyNames.eleven] = elevenKey.trim();
    if (ytDataKey.trim()) out[youtubeNames.dataKey] = ytDataKey.trim();
    if (clientSecretJson.trim()) out[youtubeNames.clientSecret] = clientSecretJson.trim();
    if (secret && tokenJson.trim()) out[secret] = tokenJson.trim();
    const yt = info?.channelId || youtubeChannelId.trim();
    if (yt) out[youtubeNames.channelId] = yt;
    return out;
  }

  async function loadVoices() {
    setVoicesBusy(true);
    setVoicesError(null);
    const out = await postOperator("/api/setup/voices", { apiKey: elevenKey.trim() });
    setVoicesBusy(false);
    if (!out.ok) {
      const data = out.data;
      setVoicesError(
        out.kind === "session" || out.kind === "network" || out.kind === "mfa" || out.kind === "mfa_enrol"
          ? operatorFailureText(t, out, t.channels.voiceFailed)
          : data.error === "key_rejected"
            ? fmt(t.channels.voiceKeyRejected, { reason: typeof data.reason === "string" && data.reason ? data.reason : "401" })
            : data.error === "missing_key"
              ? t.channels.voiceNeedsKey
              : out.kind === "forbidden"
                ? t.channels.voiceOperatorOnly
                : out.kind === "rate_limited"
                  ? t.channels.voiceRateLimited
                  : t.channels.voiceFailed,
      );
      return;
    }
    setVoices(out.data.voices as Voice[]);
  }

  async function verify() {
    if (!canVerify || verifyBusy) return;
    const request = ++verification.current;
    setVerifyBusy(true);
    setVerifyError(null);
    setInfo(null);
    const out = await postOperator("/api/setup/youtube", {
      apiKey: ytDataKey.trim(),
      channelId: youtubeChannelId.trim(),
      handle: handle.trim(),
    });
    if (verification.current !== request) return;
    setVerifyBusy(false);
    if (!out.ok) {
      const data = out.data;
      setVerifyError(
        out.kind === "session" || out.kind === "network" || out.kind === "mfa" || out.kind === "mfa_enrol" || out.kind === "forbidden"
          ? operatorFailureText(t, out, t.channels.verifyFailed)
          : data.error === "key_rejected"
            ? t.channels.verifyKeyRejected
            : data.error === "channel_not_found"
              ? t.channels.verifyNotFound
              : data.error === "missing_key"
                ? t.channels.verifyNeedsKey
                : t.channels.verifyFailed,
      );
      return;
    }
    const found = out.data as unknown as ChannelInfo;
    setInfo(found);
    // The confirmed id is authoritative — a handle lookup fills the field in.
    if (found.channelId) setYoutubeChannelId(found.channelId);
  }

  async function create() {
    const supabase = createClient();
    if (!supabase) return;

    // The last line of defence in the browser. The button is already disabled
    // without proof and the "connect" step will not advance without it, but a
    // channel nobody confirmed must not be creatable by any path from here.
    // The database refuses to ACTIVATE such a row and the scheduler refuses to
    // run it, so the three checks agree rather than one of them being load-bearing.
    if (!info) {
      setError(t.channels.verifyRequired);
      return;
    }
    if (ttsProvider === "elevenlabs" && !voiceReady) {
      setError(
        voiceTakenBy
          ? fmt(t.channels.voiceTakenWarn, { channel: voiceTakenBy })
          : t.channels.voiceRequired,
      );
      return;
    }

    setBusy(true);
    setError(null);

    // 1. Hand the keys to GitHub first. If this fails the channel is not
    //    created, so a retry does not leave a duplicate row behind.
    const secrets = pendingSecrets();
    if (Object.keys(secrets).length > 0 && ghConfigured) {
      setStage(t.channels.pushingSecrets);
      const out = await postOperator("/api/setup/secrets", { secrets });
      if (!out.ok) {
        setBusy(false);
        setStage(null);
        setError(
          out.data.error === "github_unauthorized"
            ? t.channels.secretsUnauthorized
            : operatorFailureText(t, out, t.channels.secretsFailed),
        );
        return;
      }
      setPushed((out.data.written as { name: string; result: string }[] | undefined) ?? []);
      // Accepted by GitHub — drop every value from the browser.
      setGeminiKey("");
      setPexelsKey("");
      setElevenKey("");
      setYtDataKey("");
      setClientSecretJson("");
      setTokenJson("");
    }

    // 2. Create the channel row — configuration only, no credential material.
    setStage(t.channels.creating);
    // Through create_channel (migration 0086), not a table insert: the table's
    // INSERT, credential_ref and status are closed to the browser. The channel is
    // created PAUSED by the function, never active. The reference is the channel's
    // own id unless this is the operator's organization, and the YouTube
    // confirmation (`verified_at`) is stamped by the database, never typed here:
    // for the operator's own organization from the lookup above, for anyone else's
    // by connecting YouTube on the Channels page.
    if (!orgId) {
      setBusy(false);
      setStage(null);
      setError(t.channels.createFailed);
      return;
    }
    const { error: err } = await supabase.rpc("create_channel", {
      p_channel_id: effectiveId,
      p_org: orgId,
      p_name: name.trim(),
      p_niche: niche.trim(),
      p_agent_config: {
        language,
        target_duration_seconds: duration,
        tts_provider: ttsProvider,
        edge_tts_voice: edgeVoice,
        ...(elevenVoice ? { elevenlabs_voice_id: elevenVoice } : {}),
        ...(systemPrompt.trim() ? { system_prompt: systemPrompt.trim() } : {}),
        ...(nicheRules.trim() ? { niche_rules: nicheRules.trim() } : {}),
        ...(visualStyle.trim() ? { visual_style_prompt: visualStyle.trim() } : {}),
        // Always sent, even when empty: an explicit [] means "watch nobody",
        // which is not the same as inheriting the process-wide env var.
        competitor_channel_ids: competitors
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean),
      },
      p_schedule_config: {
        publish_hour_utc: hour === "" ? null : Number(hour),
        enabled: scheduleEnabled,
      },
      // A reference and public facts only — the token itself never reaches this
      // app. Every field of the lookup came back from a public channels.list read.
      p_credential: {
        provider: "youtube",
        ref: credentialRef.trim() || effectiveId,
        youtube_channel_id: info.channelId,
        youtube_title: info.title,
        youtube_thumbnail: info.thumbnail,
        youtube_custom_url: info.customUrl,
        subscriber_count: info.subscribers ?? "",
        video_count: info.videos ?? "",
      },
      p_verified: canConfirm,
    });
    setBusy(false);
    setStage(null);
    if (err) {
      setError(err.message);
      return;
    }
    setCreated(true);
    router.refresh();
  }

  if (created) {
    return (
      <div className="ns-desk g2-desk g2-wizard flex flex-col items-start gap-5">
        <p className="g2-ok">{t.channels.created}</p>
        {info && <ChannelProof info={info} t={t} />}
        {pushed && pushed.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="g2-ok">
              {fmt(t.channels.secretsPushed, { n: pushed.length, repo: ghRepo ?? "GitHub" })}
            </p>
            <ul className="g2-note tnum flex flex-col gap-0.5">
              {pushed.map((s) => (
                <li key={s.name}>
                  {s.name} — {s.result === "created" ? t.channels.secretWritten : t.channels.secretUpdated}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="g2-note">
          {secret ? fmt(t.channels.connectHint, { id: effectiveId, secret }) : t.channels.connectHintVault}
        </p>
        <button
          type="button"
          onClick={() => router.push(path("/channels"))}
          className="btn-primary"
        >
          {t.channels.title} →
        </button>
      </div>
    );
  }

  return (
    <div className="ns-desk g2-desk g2-wizard flex flex-col gap-5">
      <ol className="g2-steps">
        {STEPS.map((s, i) => (
          <li
            key={s}
            ref={i === step ? currentStep : undefined}
            tabIndex={i === step ? -1 : undefined}
            aria-current={i === step ? "step" : undefined}
            data-state={i === step ? "current" : i < step ? "done" : "todo"}
          >
            <span className="g2-step-no">{i + 1}</span> {stepLabel(s, t)}
          </li>
        ))}
      </ol>

      <div className="flex min-h-[190px] flex-col gap-3">
        {current === "identity" && (
          <>
            <Field label={t.channels.name}>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Extinct World"
                className={inputClass}
              />
            </Field>
            <Field label={t.channels.id} hint={t.channels.idHint}>
              <input
                value={effectiveId}
                onChange={(e) => {
                  setIdTouched(true);
                  setChannelId(e.target.value);
                }}
                placeholder="extinct-world"
                className={inputClass}
                aria-invalid={Boolean(effectiveId) && !idValid}
              />
            </Field>
          </>
        )}

        {current === "niche" && (
          <Field label={t.channels.niche}>
            <input
              value={niche}
              onChange={(e) => setNiche(e.target.value)}
              placeholder="Prehistoric History"
              className={inputClass}
            />
          </Field>
        )}

        {current === "content" && (
          <>
            <Field label={t.channels.systemPrompt}>
              <textarea
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                rows={3}
                className={inputClass}
              />
            </Field>
            <Field label={t.channels.contentRules}>
              <textarea
                value={nicheRules}
                onChange={(e) => setNicheRules(e.target.value)}
                rows={2}
                className={inputClass}
              />
            </Field>
            <Field label={t.channels.competitors} hint={t.channels.competitorsHint}>
              <input
                value={competitors}
                onChange={(e) => setCompetitors(e.target.value)}
                placeholder="UCxxxxxxxx, UCyyyyyyyy"
                className={inputClass}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.channels.language}>
                <input value={language} onChange={(e) => setLanguage(e.target.value)} className={inputClass} />
              </Field>
              <Field label={t.channels.targetDuration}>
                <input
                  type="number"
                  min={60}
                  max={3600}
                  value={duration}
                  onChange={(e) => setDuration(Number(e.target.value) || 300)}
                  className={inputClass}
                />
              </Field>
            </div>
          </>
        )}

        {current === "voice" && (
          <>
            <Field label="TTS">
              <select value={ttsProvider} onChange={(e) => setTtsProvider(e.target.value)} className={inputClass}>
                <option value="edge">edge</option>
                <option value="elevenlabs">elevenlabs</option>
              </select>
            </Field>
            {ttsProvider === "edge" ? (
              <Field label={t.channels.voice}>
                <input value={edgeVoice} onChange={(e) => setEdgeVoice(e.target.value)} className={inputClass} />
              </Field>
            ) : (
              <>
                {/* Picked, never typed. A voice id is twenty characters of
                    noise that nobody remembers, so a free-text field can only
                    ever collect a guess. */}
                {voices === null ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={loadVoices}
                      disabled={voicesBusy || !elevenKey.trim()}
                      className="btn-quiet disabled:opacity-40"
                    >
                      {voicesBusy ? t.channels.voiceLoading : t.channels.voiceLoad}
                    </button>
                    {!elevenKey.trim() && (
                      <span className="g2-note">
                        {t.channels.voiceNeedsKey}
                      </span>
                    )}
                  </div>
                ) : voices.length === 0 ? (
                  <p className="g2-warn">{t.channels.voiceNone}</p>
                ) : (
                  <Field label={t.channels.voiceChoose}>
                    <select
                      value={elevenVoice}
                      onChange={(e) => setElevenVoice(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">{t.channels.voicePick}</option>
                      {voices.filter((v) => voiceRetirement(v.voiceId, now) !== "retired").map((v) => {
                        const owner = takenVoices[v.voiceId];
                        return (
                          <option key={v.voiceId} value={v.voiceId} disabled={Boolean(owner)}>
                            {v.name}
                            {v.labels ? ` — ${v.labels}` : ""}
                            {voiceRetirement(v.voiceId, now) === "leaving" ? ` · ${t.voice.leavesTag}` : ""}
                            {owner ? ` (${fmt(t.channels.voiceTaken, { channel: owner })})` : ""}
                          </option>
                        );
                      })}
                    </select>
                  </Field>
                )}
                {voicesError && <p className="g2-fail">{voicesError}</p>}
                {voiceState && (
                  <p className={voiceState === "retired" ? "g2-fail" : "g2-warn"}>
                    {fmt(voiceState === "retired" ? t.voice.retireGone : t.voice.retireLeaving, {
                      slot: t.voice.pickNarrator,
                      name: voices?.find((v) => v.voiceId === elevenVoice)?.name ?? defaultVoice(elevenVoice)?.name ?? elevenVoice,
                    })}
                  </p>
                )}
                {voiceTakenBy && (
                  <p className="g2-fail">
                    {fmt(t.channels.voiceTakenWarn, { channel: voiceTakenBy })}
                  </p>
                )}
                {/* Hear it before committing a channel to it. */}
                {elevenVoice && voices?.find((v) => v.voiceId === elevenVoice)?.previewUrl && (
                  <audio
                    controls
                    preload="none"
                    src={voices.find((v) => v.voiceId === elevenVoice)!.previewUrl}
                    className="w-full max-w-[360px]"
                  />
                )}
              </>
            )}
          </>
        )}

        {current === "visual" && (
          <Field label={t.channels.visualStyle}>
            <textarea
              value={visualStyle}
              onChange={(e) => setVisualStyle(e.target.value)}
              rows={3}
              placeholder="Cinematic prehistoric documentary: primeval forests, volcanic skies, fossil beds."
              className={inputClass}
            />
          </Field>
        )}

        {current === "schedule" && (
          <>
            <Field label={t.channels.scheduleHour}>
              <input
                type="number"
                min={0}
                max={23}
                step={1}
                value={hour}
                onChange={(e) => setHour(e.target.value === "" ? "" : Number(e.target.value))}
                className={inputClass}
                aria-invalid={!hourValid || undefined}
                aria-describedby={!hourValid ? hourErrorId : undefined}
              />
            </Field>
            {!hourValid && <p id={hourErrorId} className="g2-fail" role="status">{t.channels.scheduleHourInvalid}</p>}
            <label className="flex min-h-[44px] items-center gap-3 text-[0.9375rem] text-[var(--color-fg)]">
              <input
                className="size-5 accent-[var(--ns-act)]"
                type="checkbox"
                checked={scheduleEnabled}
                onChange={(e) => setScheduleEnabled(e.target.checked)}
              />
              {t.channels.scheduleEnabled}
            </label>
          </>
        )}

        {current === "keys" && (
          <>
            <p className="g2-note">
              {t.channels.keysHint}
            </p>
            {ghConfigured === false ? (
              <p className="g2-warn">
                {t.channels.keysNotConfigured}
              </p>
            ) : (
              ghRepo && (
                <p className="g2-note tnum">
                  {fmt(t.channels.keysTarget, { repo: ghRepo })}
                </p>
              )
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {keyNames && (
                <>
                  <Secret label={t.channels.keyGemini} value={geminiKey} onChange={setGeminiKey} name={keyNames.gemini} />
                  <Secret label={t.channels.keyPexels} value={pexelsKey} onChange={setPexelsKey} name={keyNames.pexels} />
                  <Secret label={t.channels.keyEleven} value={elevenKey} onChange={setElevenKey} name={keyNames.eleven} />
                </>
              )}
              <Secret
                label={t.channels.keyYoutubeData}
                value={ytDataKey}
                onChange={(value) => {
                  setYtDataKey(value);
                  invalidateVerification();
                }}
                name={youtubeNames.dataKey}
                hint={t.channels.keyYoutubeDataHint}
              />
            </div>
            <Field label={t.channels.keyClientSecret} hint={youtubeNames.clientSecret}>
              <textarea
                value={clientSecretJson}
                onChange={(e) => setClientSecretJson(e.target.value)}
                rows={2}
                spellCheck={false}
                autoComplete="off"
                placeholder='{"installed":{…}}'
                className={inputClass}
              />
            </Field>
            {secret && (
              <Field label={t.channels.keyToken} hint={fmt(t.channels.keyTokenHint, { secret })}>
                <textarea
                  value={tokenJson}
                  onChange={(e) => setTokenJson(e.target.value)}
                  rows={2}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder='{"refresh_token":"…"}'
                  className={inputClass}
                />
              </Field>
            )}
          </>
        )}

        {current === "connect" && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="credential ref">
                <input
                  value={credentialRef}
                  onChange={(e) => setCredentialRef(e.target.value)}
                  placeholder={effectiveId}
                  className={inputClass}
                />
              </Field>
              <Field label={`${t.channels.youtube} channel id`} hint={t.channels.handleHint}>
                <input
                  value={youtubeChannelId}
                  onChange={(e) => {
                    setYoutubeChannelId(e.target.value);
                    if (e.target.value.trim()) setHandle("");
                    invalidateVerification();
                  }}
                  placeholder="UC…"
                  className={inputClass}
                />
              </Field>
            </div>
            <Field label={t.channels.handle}>
              <input
                value={handle}
                onChange={(e) => {
                  setHandle(e.target.value);
                  // Verification looks up a supplied id before a handle. A new handle replaces an old id.
                  if (e.target.value.trim()) setYoutubeChannelId("");
                  invalidateVerification();
                }}
                placeholder="@extinctworld"
                className={inputClass}
              />
            </Field>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={verify}
                disabled={!canVerify}
                aria-disabled={verifyBusy || undefined}
                aria-busy={verifyBusy || undefined}
                className="btn-quiet disabled:opacity-40 aria-disabled:opacity-40"
              >
                {verifyBusy ? t.channels.verifying : t.channels.verify}
              </button>
              {!ytDataKey.trim() && (
                <span className="g2-note">{t.channels.verifyNeedsKey}</span>
              )}
            </div>

            {verifyError && <p className="g2-fail" role="alert">{verifyError}</p>}
            {info ? (
              <ChannelProof info={info} t={t} />
            ) : (
              <p className="g2-warn">
                {t.channels.verifyRequired}
              </p>
            )}

            <p className="g2-note">
              {secret ? fmt(t.channels.connectHint, { id: effectiveId || "…", secret }) : t.channels.connectHintVault}
            </p>
          </>
        )}

        {current === "activate" && (
          <>
            {info ? (
              <ChannelProof info={info} t={t} />
            ) : (
              <p className="g2-warn">
                {t.channels.verifyRequired}
              </p>
            )}
            <p className="g2-note">
              {t.channels.activateHint}
            </p>
          </>
        )}
      </div>

      {stage && <p className="g2-note">{stage}</p>}
      {error && <p className="g2-fail tnum" role="alert">{t.channels.createFailed}: {error}</p>}

      <div className="flex items-center justify-between gap-3 border-t border-[var(--ns-rule)] pt-5">
        <button
          type="button"
          onClick={() => goToStep(step - 1)}
          disabled={step === 0 || busy}
          className="btn-sky ghost rounded-[var(--ns-r-key)] px-5 disabled:opacity-40"
        >
          {t.channels.back}
        </button>
        {step < STEPS.length - 1 ? (
          <button
            type="button"
            onClick={() => goToStep(step + 1)}
            disabled={!canAdvance}
            className="btn-quiet g2-save disabled:opacity-40"
          >
            {t.channels.next}
          </button>
        ) : (
          <button
            type="button"
            onClick={create}
            disabled={busy || !idValid || !name.trim() || !info || !voiceReady}
            className="btn-primary disabled:opacity-40"
          >
            {busy ? t.channels.creating : t.channels.create}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The channel as YouTube itself reports it: avatar, name, handle and counts.
 *
 * Every figure here came back from channels.list moments ago. A count YouTube
 * hides (subscriber counts can be private) reads "hidden" rather than 0 — an
 * unknown is never rendered as a number.
 */
function ChannelProof({ info, t }: { info: ChannelInfo; t: Dict }) {
  const stat = (v: string | null) => (v === null ? t.channels.hidden : Number(v).toLocaleString());
  return (
    <div className="g2-proof">
      <ChannelMark name={info.title} thumbnail={info.thumbnail} />
      <div className="min-w-0">
        <div className="g2-ok">
          {t.channels.verified}
        </div>
        <div className="mt-1 truncate text-[17px] font-semibold">{info.title}</div>
        <div className="tnum truncate text-[13px] text-[var(--color-muted)]">
          {info.customUrl || info.channelId}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-8 gap-y-2 sm:ml-auto">
        <Stat label={t.channels.subscribers} value={stat(info.subscribers)} />
        <Stat label={t.channels.videoCount} value={stat(info.videos)} />
        <Stat label={t.channels.viewCount} value={stat(info.views)} />
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="g2-label">{label}</div>
      <div className="tnum mt-1 text-[1.0625rem] font-semibold tabular-nums">{value}</div>
    </div>
  );
}

const inputClass = "ns-field w-full";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="g2-label">{label}</span>
      {children}
      {hint && <span className="g2-note">{hint}</span>}
    </label>
  );
}

/**
 * A key field. Masked, never autofilled, never autocompleted — a password
 * manager must not learn these, and a screen recording must not capture them.
 */
function Secret({
  label,
  name,
  value,
  onChange,
  hint,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
}) {
  return (
    <Field label={label} hint={hint ?? name}>
      <input
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder="••••••••"
        className={inputClass}
      />
    </Field>
  );
}

type Dict = ReturnType<typeof useI18n>["t"];

function stepLabel(step: Step, t: Dict): string {
  switch (step) {
    case "identity":
      return t.channels.stepIdentity;
    case "niche":
      return t.channels.stepNiche;
    case "content":
      return t.channels.stepContent;
    case "voice":
      return t.channels.stepVoice;
    case "visual":
      return t.channels.stepVisual;
    case "schedule":
      return t.channels.stepSchedule;
    case "keys":
      return t.channels.stepKeys;
    case "connect":
      return t.channels.stepConnect;
    default:
      return t.channels.stepActivate;
  }
}
