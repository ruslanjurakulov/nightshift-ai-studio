"use client";

import { useId, useState } from "react";
import type { FilmStudioDictionary } from "@/lib/i18n/film-studio";
import { fmt } from "@/lib/i18n";
import { filmSpeakerRetirement, type SettingsDraft } from "@/lib/films";
import type { FilmModelChoice } from "@/lib/films-models";
import { VOICES } from "@/lib/voices";
import { offeredVoices, voiceRetirement } from "@/lib/voiceRetirement";
import { VoiceCatalog } from "@/components/studio/VoiceCatalog";
import { ModelAttribution } from "@/components/studio/ModelAttribution";

type Props = {
  t: FilmStudioDictionary;
  settings: SettingsDraft;
  models: FilmModelChoice[] | null;
  readOnly: boolean;
  onSettings: (patch: Partial<SettingsDraft>, field: string) => void;
};

function ModelField({ t, label, value, choices, empty, disabled, onPick, savedLabel }: {
  t: FilmStudioDictionary["models"];
  label: string;
  value: string | null | undefined;
  choices: FilmModelChoice[] | null;
  empty: string;
  disabled: boolean;
  onPick: (id: string) => void;
  savedLabel?: string;
}) {
  const id = useId();
  const savedOutsideList = value && !choices?.some((m) => m.id === value);
  const credits = new Map(choices?.flatMap((m) => m.attribution ? [[m.attribution.url, m.attribution] as const] : []));
  return (
    <div className="fs-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id} className="ns-field" value={value ?? ""}
        disabled={disabled || choices === null || (!value && !choices.some((m) => !m.lock))}
        aria-describedby={choices?.length === 0 ? id + "-hint" : undefined}
        onChange={(e) => onPick(e.target.value)}
      >
        <option value="">{t.unset}</option>
        {savedOutsideList && <option value={value} disabled>{savedLabel ?? `${value} · ${choices ? t.unavailable : t.savedChoice}`}</option>}
        {choices?.map((m) => (
          <option key={m.id} value={m.id} disabled={Boolean(m.lock)}>
            {m.displayName}{m.lock ? " · " + t.locks[m.lock] : ""}{m.preview ? " · " + t.preview : ""}
          </option>
        ))}
      </select>
      {choices?.length === 0 && <p id={id + "-hint"} className="fs-small">{empty}</p>}
      {[...credits.values()].map((line) => <ModelAttribution key={line.url} attribution={line} />)}
    </div>
  );
}

/** A model and a speaker form a single autosaved setting. Picking only a model keeps the saved voice intact. */
function Narration({ t, settings, models, readOnly, onSettings }: Props) {
  const s = t.models;
  const saved = settings.voice;
  const savedModel = saved?.source === "creative_tts" ? saved.model : saved?.source === "channel" ? "@channel" : null;
  const [picking, setPicking] = useState<string | null>(null);
  const choices = models?.filter((m) => m.capabilities.includes("tts") && m.voiceLanguages?.includes(settings.language)) ?? null;
  const selected = picking ?? savedModel;
  const editable = !readOnly && Boolean(choices?.some((m) => m.id === selected && !m.lock));
  const speaker = saved?.source === "creative_tts" && saved.model === selected ? saved.voice_id : null;
  const speakerName = VOICES.find((v) => v.id === speaker)?.name;
  // A Default voice its provider retires after 31 Dec 2026 (lib/voiceRetirement): the narration adapter refuses it from
  // 1 Jan 2027 and nothing is swapped in (rule 4), so the saved speaker says so here, and a retired one is no longer offered.
  const now = new Date();
  // The same reading the Timeline's Assemble panel shows before a price is asked (lib/films filmSpeakerRetirement).
  const retirement = speaker && saved?.source === "creative_tts" ? filmSpeakerRetirement(saved, now) : null;
  const speakerState = retirement?.state ?? null;
  const choose = (model: string) => {
    if (model) setPicking(model);
    else {
      setPicking(null);
      if (saved) onSettings({ voice: null }, "voice");
    }
  };
  const commit = (voiceId: string) => {
    if (!picking || !editable) return;
    onSettings({ voice: { source: "creative_tts", model: picking, voice_id: voiceId } }, "voice");
    setPicking(null);
  };
  return (
    <>
      <ModelField
        t={s} label={s.voiceModel} value={selected} choices={choices} disabled={readOnly}
        empty={fmt(s.noVoice, { language: t.languages[settings.language] })} onPick={choose}
        savedLabel={saved?.source === "channel" ? s.channelVoice : undefined}
      />
      {saved?.source === "channel" && !picking && <p className="fs-small">{s.channelHint}</p>}
      {speaker && !picking && <p className="fs-small">{speakerName ? fmt(s.speakerName, { name: speakerName }) : s.speakerSaved}</p>}
      {retirement && (
        <p className="fs-small text-[var(--color-warn)]" role={retirement.state === "retired" ? "alert" : undefined}>
          {fmt(retirement.state === "retired" ? s.speakerRetired : s.speakerLeaving, { name: retirement.name })}
        </p>
      )}
      {editable && !picking && selected && (
        <button type="button" className="btn-quiet min-h-11 px-3 text-sm" onClick={() => setPicking(selected)}>{s.changeSpeaker}</button>
      )}
      {editable && picking && (
        <div className="fs-field">
          <p className="fs-small">{s.pickSpeaker}</p>
          <VoiceCatalog value={speaker} onPick={commit} label={s.speaker} builtIn={
            <label className="fs-field">
              {s.speaker}
              <select className="ns-field" value={speaker && speakerName && speakerState !== "retired" ? speaker : ""} onChange={(e) => e.target.value && commit(e.target.value)}>
                <option value="">{s.chooseSpeaker}</option>
                {offeredVoices(VOICES, now).map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name}{voiceRetirement(voice.id, now) === "leaving" ? ` · ${s.speakerLeavingTag}` : ""}
                  </option>
                ))}
              </select>
            </label>
          } />
          <button type="button" className="btn-quiet min-h-11 px-3 text-sm" onClick={() => setPicking(null)}>{t.create.cancel}</button>
        </div>
      )}
    </>
  );
}

export function FilmModelSettings({ t, settings, models, readOnly, onSettings }: Props) {
  const id = useId();
  const s = t.models;
  return (
    <section className="fs-section" aria-labelledby={id} aria-describedby={models === null ? id + "-error" : undefined}>
      <h2 data-film-models-heading tabIndex={-1} className="fs-h2" id={id}>{s.heading}</h2>
      <p className="fs-small">{s.defaults}</p>
      {models === null && <p className="fs-small" id={id + "-error"} role="status">{s.loadFailed}</p>}
      <ModelField t={s} label={s.keyframe} value={settings.keyframeModel} choices={models?.filter((m) => m.capabilities.includes("t2i")) ?? null}
        empty={s.noKeyframe} disabled={readOnly} onPick={(value) => onSettings({ keyframeModel: value || null }, "keyframeModel")} />
      <ModelField t={s} label={s.clip} value={settings.clipModel} choices={models?.filter((m) => m.capabilities.includes("i2v")) ?? null}
        empty={s.noClip} disabled={readOnly} onPick={(value) => onSettings({ clipModel: value || null }, "clipModel")} />
      <Narration key={JSON.stringify([settings.language, settings.voice])} t={t} settings={settings} models={models} readOnly={readOnly} onSettings={onSettings} />
    </section>
  );
}
