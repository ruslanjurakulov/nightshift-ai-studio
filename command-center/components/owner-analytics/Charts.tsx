"use client";

/**
 * The owner analytics hub's charts, drawn as SVG on the brand tokens. No chart library: the repo has none, and the
 * three forms the hub needs (a time series with a crosshair, ranked bars, a cohort heatmap) are smaller than any
 * library's configuration surface. One y-axis per chart, always — two measures of different scale get two charts.
 *
 * Honesty rules the drawing obeys:
 * - A null point is a GAP in the line, never a dip to zero (CLAUDE.md #5). The tooltip says "unknown".
 * - A series marked `projected` is dashed and its legend says "projection"; a band is drawn only around projected
 *   points, so measured history never wears a confidence interval it does not have.
 */

import { ReportTableRegion } from "./ReportTableRegion";
import type React from "react";
import { useI18n } from "@/lib/i18n/context";
import { pct } from "@/lib/owner-analytics/format";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

export interface SeriesPoint {
  x: string;
  y: number | null;
  lo?: number | null;
  hi?: number | null;
}
export interface Series {
  key: string;
  label: string;
  points: SeriesPoint[];
  /** A projection, not a measurement: dashed, and labelled so. */
  projected?: boolean;
}

/**
 * Categorical greys (mono, owner 4 Dec 2026): each series is the card's text colour mixed into the card's own surface at
 * these percentages, so the ramp turns over with the theme (white on the dark card, black on paper) instead of being six
 * fixed greys that vanish on a light card (they did: #e5e5ea on #fff is 1.3:1). Light and dark steps alternate so neighbours
 * differ by >= 1.7:1, and every step is >= 3:1 on its card in both themes (WCAG 1.4.11; the lowest, 46%, is 3.5:1 on paper and
 * 4.6:1 on #1c1c1e). tests/ds-mono.test.tsx computes both. A series is named in its legend, so the shade only tells lines
 * apart. Identity follows the series key's position, never its rank.
 */
export const SERIES_MIX = [100, 46, 72, 50, 86, 60];

/** `--oa-series-N` where a card themes it (owner-analytics.css, owner-console.css), else the same mix from the tokens. */
export function seriesColor(index: number): string {
  const p = SERIES_MIX[index % SERIES_MIX.length];
  const ink = "var(--oa-ink, var(--ds-text))";
  const fallback = p === 100 ? ink : `color-mix(in srgb, ${ink} ${p}%, var(--oa-surface, var(--ds-surface-1)))`;
  return `var(--oa-series-${index + 1}, ${fallback})`;
}

export interface ChartLabels {
  unknown: string;
  projection: string;
  noData: string;
  /** "Show {label}" / "Hide {label}" for the legend toggles' accessible names. */
  show: string;
  hide: string;
  navigation: string;
  noVisibleSeries: string;
}

/** Drawn at the container's own width (no stretched viewBox): an 11px label must stay 11px on a phone. */
const DEFAULT_W = 720;
const PAD = { l: 52, r: 12, t: 12, b: 28 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

export function LineChart({
  series,
  format,
  labels,
  title,
  onSelectX,
  area = false,
  gradientArea = false,
  wholeNumbers = false,
  height,
}: {
  series: Series[];
  area?: boolean;
  gradientArea?: boolean;
  wholeNumbers?: boolean;
  height?: number;
  format: (n: number) => string;
  labels: ChartLabels;
  title: string;
  /** Drill-down: the x the owner clicked, so the page can scroll its table to that row. */
  onSelectX?: (x: string) => void;
}) {
  const H = height ?? 240;
  const id = useId();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hoverDate, setHoverDate] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(DEFAULT_W);
  const hasData = series.some((s) => s.points.some((p) => p.y !== null));
  useEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasData]);

  const xs = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of series) {
      for (const p of s.points) {
        if (seen.has(p.x)) continue;
        seen.add(p.x);
        out.push(p.x);
      }
    }
    return out.sort();
  }, [series]);

  const visible = series.filter((s) => !hidden.has(s.key));
  const yMax = niceMax(
    Math.max(0, ...visible.flatMap((s) => s.points.flatMap((p) => [p.y ?? 0, p.hi ?? 0]))),
  );
  const yMin = Math.min(0, ...visible.flatMap((s) => s.points.map((p) => p.lo ?? p.y ?? 0)));
  const divisions = [0, 0.25, 0.5, 0.75, 1].map((f) => yMin + f * (yMax - yMin));
  const ticks = (wholeNumbers ? [...new Set(divisions.map(Math.round))] : divisions)
    .map((value) => ({ value, label: format(value) }));
  // The localized labels can be wider than the original USD symbol, especially with compact units.
  const left = Math.min(W - 100, Math.max(PAD.l, ...ticks.map(({ label }) => label.length * 9 + 12)));
  const innerW = W - left - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const xAt = (i: number) => left + (xs.length <= 1 ? innerW / 2 : (i / (xs.length - 1)) * innerW);
  // Give two full date labels the y-axis gutter when the line itself is too narrow.
  const startLabelX = innerW < 190 ? PAD.r : left;
  const yAt = (v: number) => PAD.t + innerH - ((v - yMin) / (yMax - yMin || 1)) * innerH;
  const index = new Map(xs.map((x, i) => [x, i]));

  if (!hasData) {
    return <p className="oa-empty">{labels.noData}</p>;
  }

  const colorFor = seriesColor;

  function pathFor(s: Series, fillArea = false): string {
    let d = "";
    let pen = false;
    let firstX = 0;
    let lastX = 0;
    const baseline = yAt(0).toFixed(1);
    for (const p of s.points) {
      const i = index.get(p.x);
      if (i === undefined || p.y === null) {
        if (fillArea && pen) d += `L${lastX},${baseline}L${firstX},${baseline}Z`;
        pen = false;
        continue;
      }
      lastX = Number(xAt(i).toFixed(1));
      if (!pen) firstX = lastX;
      d += `${pen ? "L" : "M"}${lastX},${yAt(p.y).toFixed(1)}`;
      pen = true;
    }
    if (fillArea && pen) d += `L${lastX},${baseline}L${firstX},${baseline}Z`;
    return d;
  }
  function bandFor(s: Series): string | null {
    const pts = s.points.filter((p) => p.lo != null && p.hi != null && index.has(p.x));
    if (pts.length < 2) return null;
    const top = pts.map((p) => `${xAt(index.get(p.x)!).toFixed(1)},${yAt(p.hi!).toFixed(1)}`);
    const bot = pts.reverse().map((p) => `${xAt(index.get(p.x)!).toFixed(1)},${yAt(p.lo!).toFixed(1)}`);
    return `M${top.join("L")}L${bot.join("L")}Z`;
  }

  const date = hoverDate ?? selectedDate;
  const hover = date === null ? null : index.get(date) ?? null;
  const hx = hover === null ? null : xs[hover];

  // The SVG can be letterboxed when the chart card and viewBox have different proportions.
  function dateAtPointer(e: MouseEvent<SVGSVGElement>) {
    const transform = e.currentTarget.getScreenCTM();
    if (!transform) return null;
    const px = new DOMPoint(e.clientX, e.clientY).matrixTransform(transform.inverse()).x;
    const position = Math.round(((px - left) / innerW) * (xs.length - 1));
    return xs[Math.min(xs.length - 1, Math.max(0, position))] ?? null;
  }
  function preview(e: PointerEvent<SVGSVGElement>) {
    if (e.pointerType !== "touch") setHoverDate(dateAtPointer(e));
  }
  function select(e: MouseEvent<SVGSVGElement>) {
    const x = dateAtPointer(e);
    if (x === null) return;
    setHoverDate(null);
    setSelectedDate(x);
    onSelectX?.(x);
  }
  function key(e: KeyboardEvent<SVGSVGElement>) {
    const move = (position: number) => {
      e.preventDefault();
      setHoverDate(null);
      setSelectedDate(xs[Math.min(xs.length - 1, Math.max(0, position))]);
    };
    if (e.key === "ArrowRight") move((hover ?? -1) + 1);
    else if (e.key === "ArrowLeft") move((hover ?? xs.length) - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(xs.length - 1);
    else if (e.key === "Enter" && hx !== null && onSelectX) {
      e.preventDefault();
      onSelectX(hx);
    } else if (e.key === "Escape" && hx !== null) {
      e.preventDefault();
      setHoverDate(null);
      setSelectedDate(null);
    }
  }

  return (
    <figure className="oa-chart" aria-labelledby={`${id}-t`}>
      <figcaption id={`${id}-t`} className="sr-only">
        {title}
      </figcaption>
      <p id={`${id}-navigation`} className="sr-only">{labels.navigation}</p>
      {series.length > 1 && (
        <div className="oa-legend" role="group">
          {series.map((s, i) => {
            const off = hidden.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                className="oa-legend-item"
                aria-pressed={!off}
                aria-label={(off ? labels.show : labels.hide).replace("{label}", s.label)}
                onClick={() =>
                  setHidden((h) => {
                    const n = new Set(h);
                    if (n.has(s.key)) n.delete(s.key);
                    else n.add(s.key);
                    return n;
                  })
                }
                data-off={off || undefined}
              >
                <span
                  className="oa-swatch"
                  data-dashed={s.projected || undefined}
                  style={{ borderColor: colorFor(i) }}
                />
                {s.label}
                {s.projected ? ` · ${labels.projection}` : ""}
              </button>
            );
          })}
        </div>
      )}
      <div className="oa-plot" ref={plotRef}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          style={height === undefined ? undefined : { height }}
          role="img"
          aria-label={title}
          aria-describedby={`${id}-navigation`}
          aria-keyshortcuts={`ArrowLeft ArrowRight Home End Escape${onSelectX ? " Enter" : ""}`}
          tabIndex={0}
          onPointerMove={preview}
          onPointerLeave={() => setHoverDate(null)}
          onClick={select}
          onKeyDown={key}
        >
          {ticks.map(({ value, label }) => (
            <g key={value}>
              <line x1={left} x2={W - PAD.r} y1={yAt(value)} y2={yAt(value)} className="oa-grid" />
              <text x={left - 6} y={yAt(value) + 4} textAnchor="end" className="oa-axis">
                {label}
              </text>
            </g>
          ))}
          {xs.length === 1 && (
            <text x={xAt(0)} y={H - 8} className="oa-axis" textAnchor="middle">
              {xs[0]}
            </text>
          )}
          {xs.length > 1 && (
            <>
              <text x={startLabelX} y={H - 8} className="oa-axis" textAnchor="start">
                {xs[0]}
              </text>
              <text x={xAt(xs.length - 1)} y={H - 8} className="oa-axis" textAnchor="end">
                {xs[xs.length - 1]}
              </text>
            </>
          )}
          {series.map((s, i) => {
            if (hidden.has(s.key)) return null;
            const color = colorFor(i);
            const band = s.projected ? bandFor(s) : null;
            return (
              <g key={s.key}>
                {band && <path d={band} fill={color} opacity={0.12} />}
                {area && !s.projected && (
                  // Mono: a flat wash under the line, no fade (the owner's brief has no gradients behind the login).
                  <path d={pathFor(s, true)} fill={color} opacity={gradientArea ? .12 : .16} />
                )}
                <path
                  d={pathFor(s)}
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  strokeDasharray={s.projected ? "6 5" : undefined}
                  vectorEffect="non-scaling-stroke"
                  className={gradientArea ? "oa-trend-line" : undefined}
                  strokeLinejoin="round"
                />
              </g>
            );
          })}
          {hover !== null && visible.length > 0 && (
            <line x1={xAt(hover)} x2={xAt(hover)} y1={PAD.t} y2={H - PAD.b} className="oa-crosshair" />
          )}
          {hover !== null &&
            series.map((s, i) => {
              if (hidden.has(s.key)) return null;
              const p = s.points.find((q) => q.x === hx);
              if (!p || p.y === null) return null;
              return (
                <circle
                  key={s.key}
                  cx={xAt(hover)}
                  cy={yAt(p.y)}
                  r={4}
                  fill={colorFor(i)}
                  stroke="var(--oa-surface)"
                  strokeWidth={2}
                />
              );
            })}
        </svg>
        <div role="status" aria-atomic="true">
          {visible.length === 0 ? <p className="oa-empty">{labels.noVisibleSeries}</p> : hover !== null && hx && (
            <div
              className="oa-tooltip"
              style={{ left: `${(xAt(hover) / W) * 100}%` }}
              data-flip={xAt(hover) > W * 0.5 || undefined}
            >
              <div className="oa-tooltip-x">{hx}</div>
              {series.map((s, i) => {
                if (hidden.has(s.key)) return null;
                const p = s.points.find((q) => q.x === hx);
                if (!p) return null;
                return (
                  <div key={s.key} className="oa-tooltip-row">
                    <span className="oa-dot" style={{ background: colorFor(i) }} />
                    <span>
                      {s.label}
                      {s.projected ? ` · ${labels.projection}` : ""}
                    </span>
                    <span className="oa-num">{p.y === null ? labels.unknown : format(p.y)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </figure>
  );
}

export interface BarDatum {
  key: string;
  label: string;
  value: number | null;
  /** Secondary text beside the value (a count, a share). */
  note?: string;
}

/** Ranked horizontal bars. An unknown value draws no bar and says "unknown" — it is not the shortest bar. */
export function BarList({
  data,
  format,
  labels,
  onSelect,
}: {
  data: BarDatum[];
  format: (n: number) => string;
  labels: Pick<ChartLabels, "unknown" | "noData">;
  onSelect?: (key: string) => void;
}) {
  if (data.length === 0) return <p className="oa-empty">{labels.noData}</p>;
  const max = Math.max(0, ...data.map((d) => d.value ?? 0)) || 1;
  return (
    <ul className="oa-bars">
      {data.map((d) => (
        <li key={d.key}>
          <BarRow onSelect={onSelect ? () => onSelect(d.key) : undefined}>
            <span className="oa-bar-label">{d.label}</span>
            <span className="oa-bar-track" aria-hidden>
              {d.value !== null && <span className="oa-bar-fill" style={{ width: `${Math.max(0, (d.value / max) * 100)}%` }} />}
            </span>
            <span className="oa-num">{d.value === null ? labels.unknown : format(d.value)}</span>
            {d.note && <span className="oa-bar-note">{d.note}</span>}
          </BarRow>
        </li>
      ))}
    </ul>
  );
}

/** A row is a button only when it leads somewhere; otherwise it is plain content, not a disabled control. */
function BarRow({ onSelect, children }: { onSelect?: () => void; children: React.ReactNode }) {
  return onSelect ? (
    <button type="button" className="oa-bar-row" onClick={onSelect}>
      {children}
    </button>
  ) : (
    <div className="oa-bar-row">{children}</div>
  );
}

export interface HeatRow {
  key: string;
  label: string;
  size: number;
  /** Share retained per month offset (0 = the signup month); null = that month has not happened yet. */
  cells: Array<number | null>;
}

/** A cohort heatmap: one hue, light to dark by share. A month that has not happened yet is blank, not 0%. */
export function CohortHeatmap({
  label,
  rows,
  monthTemplate,
  sizeLabel,
  labels,
}: {
  label: string;
  rows: HeatRow[];
  /** "M{n}": a string, not a function, because a server page renders this client component. */
  monthTemplate: string;
  sizeLabel: string;
  labels: Pick<ChartLabels, "noData">;
}) {
  const { locale } = useI18n();
  const percent = (v: number) => pct(v, locale);
  const monthLabel = (i: number) => monthTemplate.replace("{n}", String(i));
  if (rows.length === 0) return <p className="oa-empty">{labels.noData}</p>;
  const width = Math.max(...rows.map((r) => r.cells.length));
  return (
    <ReportTableRegion label={label}>
      <table className="oa-heat">
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">{sizeLabel}</th>
            {Array.from({ length: width }, (_, i) => (
              <th scope="col" key={i}>
                {monthLabel(i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              <td className="oa-num">{r.size}</td>
              {Array.from({ length: width }, (_, i) => {
                const v = r.cells[i];
                if (v === null || v === undefined) return <td key={i} className="oa-heat-na" />;
                return (
                  <td
                    key={i}
                    className="oa-num oa-heat-cell"
                    // The card's ink at most 32% over the card, so the ink on the fullest cell keeps at least 4.5:1 (5.9:1 white on
                    // #1c1c1e, 9.4:1 black on paper). It was fixed white, which vanished on the owner console's paper card.
                    style={{ background: `color-mix(in srgb, var(--oa-ink, var(--ds-text)) ${Math.round(6 + v * 26)}%, transparent)` }}
                    title={`${r.label} · ${monthLabel(i)}: ${percent(v)}`}
                  >
                    {percent(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </ReportTableRegion>
  );
}
