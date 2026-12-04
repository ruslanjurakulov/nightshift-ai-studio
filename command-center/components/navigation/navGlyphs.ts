import type { NavKey } from "@/lib/navigation";

/**
 * Nightshift's own navigation glyphs (owner, 4 Dec 2026): drawn here on a 24 grid, round caps and joins, so the rail, the
 * customer sidebar and the phone's bottom bar can show a section in two weights of one silhouette — `regular` (outlined,
 * the resting state) and `filled` (the same outline filled, the current section). The library the rest of the app uses
 * (lucide) has one weight only, and a thicker stroke was the only "you are here" it could give.
 *
 * Each glyph is three kinds of path, so both weights come from one drawing:
 * - `body`: closed shapes. Outlined in `regular`; filled (and outlined, so the silhouette keeps its size) in `filled`.
 * - `cut`: details inside the body (a door, a tick, a check). Stroked in `regular`; cut out of the fill in `filled`.
 * - `line`: strokes outside the body (a handle, a cable). Stroked in both.
 * - `dot`: small solid marks (an eye, the record dot). Solid in both; in `filled` a gap is cut around them, so they stay apart.
 * Plain data, no React: tests read it, and NavGlyph.tsx draws it.
 */
export interface GlyphDraw {
  body: string;
  cut?: string;
  line?: string;
  dot?: string;
}

const circle = (cx: number, cy: number, r: number) => `M${cx} ${cy - r}a${r} ${r} 0 1 1 0 ${2 * r}a${r} ${r} 0 1 1 0 ${-2 * r}z`;

export const GLYPHS = {
  house: { body: "M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" },
  // The record key: making something is a REC press (IDENTITY.md §Iconography).
  record: { body: circle(12, 12, 8.5), dot: circle(12, 12, 3) },
  sliders: { body: `${circle(15, 7, 2)}${circle(9, 17, 2)}`, line: "M4 7h9M17 7h3M4 17h3M11 17h9" },
  palette: {
    body: "M12 4a8 8 0 0 0 0 16c1.1 0 1.8-.8 1.8-1.7 0-1.3-1.3-1.6-1.3-2.8 0-1 .8-1.7 1.8-1.7h2.2a3.5 3.5 0 0 0 3.5-3.5C20 6.8 16.4 4 12 4z",
    dot: `${circle(8, 11, 1.2)}${circle(10, 7.6, 1.2)}${circle(14.4, 7.6, 1.2)}`,
  },
  swatch: {
    body: "M4 6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v12a4 4 0 0 1-8 0z",
    line: "M12 8.5l3-3a2 2 0 0 1 2.8 0l1.4 1.4a2 2 0 0 1 0 2.8L12 17M8 22h10a2 2 0 0 0 2-2v-3",
    dot: circle(8, 18, 1.2),
  },
  grid: { body: "M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z" },
  network: {
    body: `${circle(6, 6.5, 2)}${circle(18, 6.5, 2)}${circle(12, 17, 3)}`,
    line: "M7.1 8.2l3.3 6.1M16.9 8.2l-3.3 6.1M8 6.5h8",
  },
  bubble: { body: "M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", cut: "M8.5 10.5h7" },
  sparkle: {
    body: "M12 3l1.9 5.6c.3.8.9 1.3 1.6 1.6L21 12l-5.5 1.8c-.8.3-1.3.9-1.6 1.6L12 21l-1.9-5.6c-.3-.8-.9-1.3-1.6-1.6L3 12l5.5-1.8c.8-.3 1.3-.9 1.6-1.6z",
  },
  folder: { body: "M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" },
  film: { body: "M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z", dot: "M10 9.2v5.6l4.6-2.8z" },
  tray: {
    body: "M4 13l2.2-6.6A1.5 1.5 0 0 1 7.6 5.4h8.8a1.5 1.5 0 0 1 1.4 1L20 13v5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z",
    cut: "M4 13h4.5l1 2h5l1-2H20",
  },
  flame: { body: "M12 3.5c.4 3.1 4.5 5.1 4.5 9.7a4.5 4.5 0 0 1-9 0c0-2.4 1.1-3.9 2.4-5 .1 1.5.8 2.4 1.7 2.8-.3-2.6.1-5.1.4-7.5z" },
  target: { body: circle(12, 12, 8.5), cut: circle(12, 12, 4.5), dot: circle(12, 12, 1.4) },
  person: { body: `${circle(12, 7.5, 3.5)}M5 20c0-3.6 3.1-6.5 7-6.5s7 2.9 7 6.5z` },
  people: {
    body: `${circle(9, 7.5, 3)}M3 19.5c0-3 2.7-5.5 6-5.5s6 2.5 6 5.5z`,
    line: "M15.5 4.8a3 3 0 0 1 0 5.4M17.5 14.3c2 .6 3.5 2.6 3.5 5.2",
  },
  personCircle: { body: circle(12, 12, 8.5), cut: `${circle(12, 10, 2.5)}M7.8 17.6c.9-1.6 2.4-2.6 4.2-2.6s3.3 1 4.2 2.6` },
  card: {
    body: "M4 5.5h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z",
    cut: `${circle(8.5, 11, 1.75)}M6 16c.5-1.2 1.4-1.8 2.5-1.8s2 .6 2.5 1.8M14 10h4M14 13.5h3`,
  },
  picture: {
    body: "M5 4.5h14A1.5 1.5 0 0 1 20.5 6v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5z",
    cut: "M3.5 16l4.5-4.5 3.5 3.5 2.5-2.5 6.5 6.5",
    dot: circle(15.5, 9, 1.5),
  },
  scissors: { body: `${circle(6.5, 6, 2.5)}${circle(6.5, 18, 2.5)}`, line: "M8.6 7.4 20 17M8.6 16.6 20 7" },
  flow: { body: "M4 4h6v6H4zM14 14h6v6h-6z", line: "M10 7h2.5A1.5 1.5 0 0 1 14 8.5V14" },
  pipeline: { body: `${circle(5, 12, 2.2)}${circle(12, 12, 2.2)}${circle(19, 12, 2.2)}`, line: "M7.2 12h2.6M14.2 12h2.6" },
  branch: { body: `${circle(7, 6, 2)}${circle(7, 18, 2)}${circle(17, 8, 2)}`, line: "M7 8v8M17 10c0 3-3 4-8.3 6.3" },
  bars: { body: "M5 13h3v7H5zM10.5 8h3v12h-3zM16 4h3v16h-3z" },
  pie: { body: "M11 4.1A8 8 0 1 0 19.9 13H11zM14 3.5V10h6.5A6.5 6.5 0 0 0 14 3.5z" },
  trend: { body: "M15 7h5v5z", line: "M4 17l5.5-5.5 3.5 3.5 6-6" },
  key: { body: circle(8, 12, 3.5), line: "M11.5 12H20M17.5 12v3M20 12v2.5" },
  chip: { body: "M7 7h10v10H7z", cut: "M10 10h4v4h-4z", line: "M10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3" },
  wallet: {
    body: "M4 7.5A1.5 1.5 0 0 1 5.5 6H18a1.5 1.5 0 0 1 1.5 1.5V18a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 18z",
    cut: "M4 9.5h15.5",
    dot: circle(16, 14, 1.25),
  },
  coin: { body: circle(12, 12, 8.5), cut: circle(12, 12, 4.5) },
  battery: { body: "M4.5 8h13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z", cut: "M7 10.5v3M10 10.5v3", line: "M21 10.5v3" },
  gauge: { body: "M4 16.5a8 8 0 0 1 16 0z", cut: "M12 16.5l3.5-4.5" },
  stack: {
    body: "M4.5 9.5h15a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z",
    line: "M6 6.5h12M8 3.5h8",
    dot: "M10.5 12.2v4.6l3.8-2.3z",
  },
  bot: {
    body: "M6 9h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 18 19H6a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 6 9z",
    line: "M12 9V5.5M2.5 13v2.5M21.5 13v2.5",
    dot: `${circle(9, 13.75, 1.25)}${circle(15, 13.75, 1.25)}`,
  },
  clipboardCheck: {
    body: "M6.5 5h11a1 1 0 0 1 1 1v13.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9.5 3.5h5v3h-5z",
    cut: "M9 13l2 2 4-4",
  },
  clipboardLines: {
    body: "M6.5 5h11a1 1 0 0 1 1 1v13.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9.5 3.5h5v3h-5z",
    cut: "M9 11h6M9 14.5h6M9 18h4",
  },
  bulb: {
    body: "M12 3.5a5.5 5.5 0 0 1 3.3 9.9c-.5.4-.8.9-.8 1.5V16h-5v-1.1c0-.6-.3-1.1-.8-1.5A5.5 5.5 0 0 1 12 3.5z",
    line: "M9.5 19h5M10.5 21.5h3",
  },
  cap: { body: "M2.5 9.5 12 5l9.5 4.5L12 14z", line: "M6.5 11.5V16c0 1.2 2.5 2.5 5.5 2.5s5.5-1.3 5.5-2.5v-4.5M21.5 9.5V14" },
  database: {
    body: "M5 6.5C5 5.1 8.1 4 12 4s7 1.1 7 2.5v11c0 1.4-3.1 2.5-7 2.5s-7-1.1-7-2.5z",
    cut: "M5 6.5c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5",
  },
  hash: { body: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", cut: "M10.5 8l-1 8M14.5 8l-1 8M8 10.5h8.5M7.5 13.5h8.5" },
  magnifier: { body: circle(10.5, 10.5, 6.5), line: "M15.5 15.5 20 20" },
  ruler: { body: "M4 8h16a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z", cut: "M7 8v3M10.5 8v2M14 8v3M17.5 8v2" },
  loop: { body: circle(12, 12, 8.5), cut: "M8.5 12a3.5 3.5 0 0 1 6.3-2.1M15.5 12a3.5 3.5 0 0 1-6.3 2.1M15 7.5V10h-2.5M9 16.5V14h2.5" },
  flag: { body: "M6 4.5h11l-2.5 4 2.5 4H6z", line: "M6 4v16.5" },
  building: {
    body: "M5 20V5.5A1.5 1.5 0 0 1 6.5 4h6A1.5 1.5 0 0 1 14 5.5V20zM14 10h4.5a1.5 1.5 0 0 1 1.5 1.5V20h-6z",
    cut: "M8 8h3M8 11.5h3M8 15h3",
    line: "M3 20h18",
  },
  terminal: { body: "M4.5 5h15a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", cut: "M7.5 9.5 10 12l-2.5 2.5M12.5 14.5h4" },
  lock: { body: "M6 11h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z", cut: "M12 14.5v2", line: "M8 11V8a4 4 0 0 1 8 0v3" },
  shieldCheck: { body: "M12 3.5l7 2.5v5.5c0 4.3-3 7.6-7 9-4-1.4-7-4.7-7-9V6z", cut: "M9 12l2 2 4-4" },
  megaphone: { body: "M4 10v4a1 1 0 0 0 1 1h2.5l7.5 4V5L7.5 9H5a1 1 0 0 0-1 1z", line: "M18.5 9.5a3.5 3.5 0 0 1 0 5M8 15l1.2 4.5" },
  bell: { body: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z", line: "M10 20.5a2.2 2.2 0 0 0 4 0" },
  clock: { body: circle(12, 12, 8.5), cut: "M12 7.5V12l3 2" },
  plug: { body: "M7.5 8h9v3.5a4.5 4.5 0 0 1-9 0z", line: "M10 4v4M14 4v4M12 16v4.5" },
  alert: { body: "M10.3 4.6a2 2 0 0 1 3.4 0l7 12a2 2 0 0 1-1.7 3H5a2 2 0 0 1-1.7-3z", cut: "M12 9.5v3.5", dot: circle(12, 16.4, 1) },
  doc: { body: "M6.5 3.5H14l4.5 4.5v11.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z", cut: "M14 3.5V8h4.5M9 12.5h6M9 16h6" },
} satisfies Record<string, GlyphDraw>;

export type GlyphName = keyof typeof GLYPHS;

/** One glyph per section, for every surface that lists sections. Sections that share a job share a drawing (two key sections). */
export const NAV_GLYPH: Record<NavKey, GlyphName> = {
  hub: "record",
  home: "house",
  settings: "sliders",
  design: "palette",
  command: "grid",
  brain: "network",
  nightshiftAi: "bubble",
  create: "sparkle",
  projects: "folder",
  videos: "film",
  inbox: "tray",
  studio: "record",
  trends: "flame",
  brandLook: "palette",
  styles: "swatch",
  ads: "target",
  characterStudio: "person",
  library: "picture",
  editor: "scissors",
  workflows: "flow",
  pipeline: "pipeline",
  analytics: "bars",
  channels: "people",
  accounts: "personCircle",
  portfolio: "pie",
  providers: "key",
  models: "chip",
  margin: "trend",
  ownerAnalytics: "pie",
  customers: "card",
  billing: "wallet",
  credits: "coin",
  usage: "battery",
  series: "stack",
  agents: "bot",
  jobs: "clipboardCheck",
  advisory: "bulb",
  intelligence: "network",
  decisions: "branch",
  learning: "cap",
  memory: "database",
  topics: "hash",
  research: "magnifier",
  measure: "ruler",
  feedback: "loop",
  autonomy: "gauge",
  onboarding: "flag",
  organization: "building",
  developers: "terminal",
  security: "lock",
  approvals: "shieldCheck",
  marketing: "megaphone",
  modelKeys: "key",
  alerts: "bell",
  audit: "clipboardLines",
  timeMachine: "clock",
  integrations: "plug",
  errors: "alert",
  logs: "doc",
};

/** The menu: two lines of unequal length (the reference's), the same in both weights — it opens a list, it is never "current". */
export const MENU_GLYPH = "M4 9h16M4 15h10";
