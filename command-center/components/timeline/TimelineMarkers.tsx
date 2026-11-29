"use client";

import { useRef } from "react";
import { Bookmark, Plus, X } from "lucide-react";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { formatTimecode } from "@/components/ui/Timecode";
import { fmt, type Locale } from "@/lib/i18n/core";
import type { TimelineMarkerModel } from "./useTimelineMarkers";

export { useTimelineMarkers } from "./useTimelineMarkers";
export type { TimelineMarker, TimelineMarkerModel, TimelineMarkerScope } from "./useTimelineMarkers";

const words = {
  en: { title: "Markers", add: "Add marker", empty: "No markers yet.", jump: "Jump to marker at {time}",
    remove: "Remove marker at {time}", outside: "Outside the current cut", device: "Your markers are saved in this browser.",
    temporary: "Markers are kept until you leave this page.",
    added: "Marker added at {time}.", removed: "Marker removed at {time}.", duplicate: "A marker is already at {time}.",
    full: "Remove a marker before adding another." },
  uz: { title: "Markerlar", add: "Marker qo‘shish", empty: "Hali marker yo‘q.", jump: "{time} dagi markerga o‘tish",
    remove: "{time} dagi markerni o‘chirish", outside: "Joriy montajdan tashqarida", device: "Markerlaringiz shu brauzerda saqlanadi.",
    temporary: "Markerlar shu sahifadan chiqquningizcha saqlanadi.",
    added: "{time} ga marker qo‘shildi.", removed: "{time} dagi marker o‘chirildi.", duplicate: "{time} da marker bor.",
    full: "Yangi marker qo‘shish uchun avval bittasini o‘chiring." },
  ru: { title: "Метки", add: "Добавить метку", empty: "Меток пока нет.", jump: "Перейти к метке на {time}",
    remove: "Удалить метку на {time}", outside: "За пределами текущего монтажа", device: "Ваши метки сохраняются в этом браузере.",
    temporary: "Метки сохранятся, пока вы не покинете эту страницу.",
    added: "Метка добавлена на {time}.", removed: "Метка на {time} удалена.", duplicate: "На {time} уже есть метка.",
    full: "Удалите одну из меток, чтобы добавить новую." },
} satisfies Record<Locale, Record<string, string>>;

/** The frame is already resolved at this rate. Format it without a second seek rounding. */
export function markerTimecode(frame: number, fps: number): string {
  if (!Number.isSafeInteger(frame) || !Number.isSafeInteger(fps) || fps <= 0) return "—";
  return formatTimecode(frame / fps, "frames", { fps });
}

/** The toolbar can scroll on touch screens. Its popover is portalled to the viewport. */
export function TimelineMarkers({ model, locale, position, onSeek }: {
  model: TimelineMarkerModel;
  locale: Locale;
  position: number;
  onSeek: (seconds: number) => void;
}) {
  const addButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  if (!model.available) return null;
  const t = words[locale];
  const feedback = model.feedback;
  const status = feedback ? (feedback.type === "full" ? t.full : fmt(t[feedback.type], { time: markerTimecode(feedback.frame, model.fps) })) : "";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" ref={opener} className="ns-chip shrink-0 justify-center" aria-label={t.title}>
          <Bookmark className="size-4" aria-hidden="true" />
          {t.title}
        </button>
      </PopoverTrigger>
      <div className="sr-only" role="status">{status}</div>
      <PopoverContent aria-label={t.title} align="start" className="max-h-[var(--radix-popover-content-available-height)] overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <strong className="text-sm">{t.title}</strong>
          <button type="button" ref={addButton} className="ns-chip justify-center" aria-keyshortcuts="M" disabled={!model.canAdd}
            onClick={() => model.add(position)}>
            <Plus className="size-4" aria-hidden="true" />
            {t.add}
          </button>
        </div>
        <p className="mt-2 text-xs text-[var(--ds-muted)]">{model.persistent ? t.device : t.temporary}</p>
        {model.markers.length ? (
          <ul className="mt-2 grid gap-1">
            {model.markers.map((marker) => {
              const time = markerTimecode(marker.frame, model.fps);
              return (
                <li key={marker.frame} className="flex items-center gap-1">
                  <PopoverClose asChild>
                    <button type="button" className="ns-chip min-w-0 grow justify-start" disabled={!marker.inRange}
                      aria-label={`${fmt(t.jump, { time })}${marker.inRange ? "" : `, ${t.outside}`}`} onClick={() => onSeek(marker.seconds)}>
                      <span className="ns-tc">{time}</span>
                      {!marker.inRange && <span className="text-xs">{t.outside}</span>}
                    </button>
                  </PopoverClose>
                  <button type="button" className="ns-chip min-w-11 justify-center px-0" aria-label={fmt(t.remove, { time })}
                    title={fmt(t.remove, { time })} onClick={() => {
                      if (model.remove(marker.frame)) (model.canAdd ? addButton : opener).current?.focus();
                    }}>
                    <X className="size-4" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : <p className="mt-2 text-sm text-[var(--ds-muted)]">{t.empty}</p>}
      </PopoverContent>
    </Popover>
  );
}
