import { useId } from "react";
import type { NavKey } from "@/lib/navigation";
import { GLYPHS, MENU_GLYPH, NAV_GLYPH } from "./navGlyphs";
import "./nav-glyph.css";

export type GlyphVariant = "regular" | "filled";

/** 1.75 on the 24 grid: the reference's weight, between lucide's 2 (heavy at 20px) and 1.5 (faint on #000 at 18px). */
const STROKE = 1.75;
const strokeProps = { fill: "none", stroke: "currentColor", strokeWidth: STROKE, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/**
 * A section's glyph in one of its two weights: `regular` at rest, `filled` for the current section (navGlyphs.ts). Always
 * aria-hidden: the link around it carries the name (a visible label, or aria-label where the bar shows icons only).
 * The filled weight cuts its details out with a mask; the mask's id comes from useId, because a fixed id would point every
 * bar at the first copy in the document, and a copy inside a hidden rail (display: none) draws nothing.
 */
export function NavGlyph({ name, variant = "regular", className }: { name: NavKey; variant?: GlyphVariant; className?: string }) {
  const g: { body: string; cut?: string; line?: string; dot?: string } = GLYPHS[NAV_GLYPH[name]];
  const id = `ng${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const filled = variant === "filled";
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} aria-hidden="true" focusable="false" className={className ? `nav-glyph ${className}` : "nav-glyph"} data-variant={variant} data-glyph={NAV_GLYPH[name]}>
      {filled ? (
        <>
          {(g.cut || g.dot) && (
            <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
              <rect width="24" height="24" fill="#fff" />
              {g.cut && <path d={g.cut} {...strokeProps} stroke="#000" />}
              {/* A ring of gap around each dot, so it stays a dot inside the fill rather than vanishing into it. */}
              {g.dot && <path d={g.dot} {...strokeProps} stroke="#000" strokeWidth={STROKE * 1.4} />}
            </mask>
          )}
          <path d={g.body} {...strokeProps} fill="currentColor" mask={g.cut || g.dot ? `url(#${id})` : undefined} />
          {g.dot && <path d={g.dot} fill="currentColor" />}
        </>
      ) : (
        <>
          <path d={g.body} {...strokeProps} />
          {g.cut && <path d={g.cut} {...strokeProps} />}
          {g.dot && <path d={g.dot} fill="currentColor" />}
        </>
      )}
      {g.line && <path d={g.line} {...strokeProps} />}
    </svg>
  );
}

/** The menu key's glyph: two lines of unequal length. */
export function MenuGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} aria-hidden="true" focusable="false" className={className ? `nav-glyph ${className}` : "nav-glyph"} data-glyph="menu">
      <path d={MENU_GLYPH} {...strokeProps} />
    </svg>
  );
}
