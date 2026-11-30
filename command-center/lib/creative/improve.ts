/**
 * "Improve with AI" where the file is — the pure half (tests/improve-ai.test.ts).
 *
 * A library tile, the library viewer and an editor clip or overlay picture
 * offer the AI tools that fit the file's type. Nothing here prices, starts or
 * spends anything: every tool is an EXISTING Studio tool opened with the file
 * already chosen (`/create?tool=…&source=…`, the same link the library's
 * "Use in Studio" uses), and the Studio shows the database's price before
 * anything starts. A tool no model is sold for on this deployment is listed as
 * "not available yet" rather than hidden or offered as a dead end.
 *
 * Auto-captions are the one tool that is not a Studio tool: they are made in
 * the editor from a clip (components/editor/CaptionsPanel), so for them the
 * entry opens the editor on its Captions panel instead of a link here.
 */
import { isSourceRange, isUuid, parseEditorCut } from "@/lib/creative/operations";
import { MODEL_ID_RE } from "@/lib/models-admin";
import { modelsFor, promptRule, wordsMax, type StudioJob, type StudioModel, type StudioPrefill } from "@/lib/creative/studio";

export type ImproveKind = "image" | "video" | "audio";

export function isImproveKind(v: unknown): v is ImproveKind {
  return v === "image" || v === "video" || v === "audio";
}

/** Studio tools that start from a file, plus captions (made in the editor). */
export const IMPROVE_STUDIO_TOOLS = ["upscale", "remove_bg", "edit", "i2v", "video_upscale", "dub", "voice_change", "video_edit"] as const;
export type ImproveStudioTool = (typeof IMPROVE_STUDIO_TOOLS)[number];
export type ImproveTool = ImproveStudioTool | "captions";

/** What fits each file type, in the order the menu lists it. */
export const IMPROVE_TOOLS: Record<ImproveKind, readonly ImproveTool[]> = {
  // Sharper and bigger, background out, change by words, bring to life.
  image: ["upscale", "remove_bg", "edit", "i2v"],
  // Sharper and bigger, subtitles, another language, another voice.
  video: ["video_upscale", "video_edit", "captions", "dub", "voice_change"],
  // Another voice, another language.
  audio: ["voice_change", "dub"],
};

export function improveTools(kind: unknown): readonly ImproveTool[] {
  return isImproveKind(kind) ? IMPROVE_TOOLS[kind] : [];
}

export function isStudioTool(tool: ImproveTool): tool is ImproveStudioTool {
  return tool !== "captions";
}

/**
 * The most words "Improve with AI" carries into the Studio. They travel in the address, so they are held well under
 * what a proxy or a browser would cut (the Studio's own box takes up to 4000, and the person can keep typing there).
 */
export const IMPROVE_PROMPT_MAX = 1000;

/** The words' limit for one tool: the smaller of the address's and the tool's own (lib/creative/studio wordsMax). */
export function improvePromptMax(tool: ImproveStudioTool): number {
  return Math.min(IMPROVE_PROMPT_MAX, wordsMax(tool));
}

/**
 * Whether the tool is asked by words — the same rule the Studio's box follows (lib/creative/studio promptRule):
 * "required" (edit by prompt), "optional" (animate) or "none" (cut out, upscale, the video and voice tools, captions).
 */
export function improveWords(tool: ImproveTool): "required" | "optional" | "none" {
  return isStudioTool(tool) ? promptRule(tool) : "none";
}

/** "Auto" as the address carries it: the database picks the model at the Studio's quote (0075). */
export const AUTO_MODEL = "auto";

// Never part of what a person typed on purpose, and the words travel in a link anyone can craft: C0 controls other
// than a line break and a tab, DEL and the C1 controls; every format character (Unicode Cf: the bidi overrides and isolates,
// which would make the words shown in the Studio's box read in another order than they are sent, the zero-width spaces,
// joiners and marks, the word joiner and invisible operators, the byte-order mark, the soft hyphen, the Arabic letter mark,
// the Mongolian vowel separator, the interlinear annotation marks, the Egyptian/shorthand/musical format controls); the
// fillers that draw nothing (U+034F, the Hangul fillers U+115F/1160/3164/FFA0, the Khmer inherent vowels U+17B4/17B5, the
// Mongolian selectors U+180B-180F, U+FFF0-FFF8); and the WHOLE tag-and-selector plane block U+E0000-E0FFF, not just its
// assigned ranges: Breach (S8, BR-1) spelled a hidden sentence as U+E0080+byte, which browsers draw as nothing and the old
// set (E0000-E007F, E0100-E01EF) let through. Same set as migration 0090's inbox_clean_text. The prepended concatenation
// marks (U+0600-0605, U+06DD, U+070F, U+0890/0891, U+08E2, U+110BD, U+110CD) are Cf but visible, so they stay.
// tools/export_showcase.py CONTROL_RE is the same set.
const CONTROL =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u3164\uFFA0\uFFF0-\uFFF8\u{E0000}-\u{E0FFF}]|(?![\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}])\p{Cf}/gu;
/** A variation selector alone is ordinary (U+FE0F after a symbol makes it an emoji); a run of them shows nothing at all. */
const VS_RUN = /[\uFE00-\uFE0F]{2,}/g;

/** Every character above out of words that came in a link. */
function stripInvisible(s: string): string {
  return s.replace(CONTROL, "").replace(VS_RUN, "");
}

/**
 * At most `max` UTF-16 units (the box's maxLength measure; the database's char_length counts code points, never more)
 * without cutting a character in half: a surrogate pair split at the limit would leave a lone half, which the Studio
 * box draws as a replacement mark and the database stores as it is.
 */
function cutWhole(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * Typed words as the address may carry them: control and bidi characters out, trimmed, cut to the tool's limit on a
 * whole character. Empty for a tool that takes no words — the Studio sends none for it, and the database would refuse
 * them.
 */
export function cleanImprovePrompt(tool: ImproveStudioTool, raw: unknown): string {
  if (typeof raw !== "string" || improveWords(tool) === "none") return "";
  return cutWhole(stripInvisible(raw).trim(), improvePromptMax(tool)).trim();
}

/**
 * The text tools a link may also start with words: a model sample's "Try it" on the public site (lib/site/showcase-link.ts) opens
 * `/create?tool=t2v&model=…&prompt=…`. Same cleaning and bound as the file tools above; it only fills the box (CLAUDE.md #3).
 */
export const LINK_PROMPT_TOOLS = ["t2i", "t2v"] as const;
export type LinkPromptTool = ImproveStudioTool | (typeof LINK_PROMPT_TOOLS)[number];

export function isLinkPromptTool(tool: unknown): tool is LinkPromptTool {
  return (IMPROVE_STUDIO_TOOLS as readonly unknown[]).includes(tool) || (LINK_PROMPT_TOOLS as readonly unknown[]).includes(tool);
}

/**
 * A link's words before any tool is known (the home page's attached file: the tool follows what the library registers it as),
 * cleaned as below and bounded only by what a link carries. The tool's own limit is applied once the tool is chosen.
 */
export function cleanLinkWords(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return cutWhole(stripInvisible(raw).trim(), IMPROVE_PROMPT_MAX).trim();
}

/** A link's words for any tool that takes them from a link, cleaned and bounded as cleanImprovePrompt does. */
export function cleanLinkPrompt(tool: LinkPromptTool, raw: unknown): string {
  if (typeof raw !== "string" || promptRule(tool) === "none") return "";
  return cutWhole(stripInvisible(raw).trim(), Math.min(IMPROVE_PROMPT_MAX, wordsMax(tool))).trim();
}

/**
 * The Studio link (without the channel prefix) that opens `tool` with the file
 * chosen. null for captions (not a Studio tool) and for an id that is not a
 * well-formed file id (the Studio would refuse it). `project` is an editor
 * project the person came from: the Studio then offers "Add to project" on the
 * finished result and a way back. `model` (an id, or "auto") and `prompt` (the
 * words typed in the panel) only fill the Studio's form: it keeps a model only if
 * it offers it for that tool, and nothing is priced until it shows its own price.
 */
export function improveHref(
  tool: ImproveTool,
  assetId: string,
  project?: string | null,
  pick: { model?: string | null; prompt?: string | null; target?: ClipReturnTarget } = {},
): string | null {
  if (!isStudioTool(tool) || !isUuid(assetId)) return null;
  const q = new URLSearchParams({ tool, source: assetId });
  if (project && isUuid(project)) q.set("project", project);
  if (q.has("project") && pick.target?.source === assetId) setClipParams(q, pick.target);
  if (pick.model && (pick.model === AUTO_MODEL || MODEL_ID_RE.test(pick.model))) q.set("model", pick.model);
  const words = cleanImprovePrompt(tool, pick.prompt);
  if (words) q.set("prompt", words);
  return `/create?${q.toString()}`;
}

/**
 * The models the panel may offer for a tool: the Studio's own list for that capability, in its order. null = the
 * list was not read (the Studio picks). "Auto" is offered where the Studio offers it: more than one model to choose.
 */
export function improveModels(models: readonly StudioModel[] | null, tool: ImproveTool, durationS?: number | null): { models: StudioModel[]; auto: boolean } | null {
  if (models === null) return null;
  if (!isStudioTool(tool)) return { models: [], auto: false };
  const list = modelsFor([...models], tool);
  if (tool === "video_edit") {
    const eligible = list.filter(m => !m.preview && !m.lock && typeof durationS === "number" &&
      Number.isFinite(durationS) && durationS > 0 && m.maxSourceSeconds != null && durationS <= m.maxSourceSeconds);
    return { models: eligible, auto: false };
  }
  return { models: list, auto: list.length > 1 };
}

const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/**
 * The create page's half of the link: `model=auto` starts the form on Auto, and `prompt` fills the box — cleaned and
 * bounded exactly as the link was built, and only for a tool that takes words. A form that already has words (a
 * template) keeps them. It fills the form and nothing else: no price, no hold, no start (CLAUDE.md #3).
 */
export function prefillFromImprove(initial: StudioPrefill | null, q: { model?: unknown; prompt?: unknown }): StudioPrefill | null {
  if (!initial) return initial;
  let out = initial;
  if (one(q.model) === AUTO_MODEL) out = { ...out, model: "", auto: true };
  const tool = out.capability as string;
  if (!out.prompt && isLinkPromptTool(tool)) {
    const words = cleanLinkPrompt(tool, one(q.prompt));
    if (words) out = { ...out, prompt: words };
  }
  return out;
}

/**
 * Is a tool sold on this deployment? `available` is the capabilities the
 * database would sell a model for (sellable_models); null = not known (the
 * read failed), where the tool is still offered and the Studio says plainly
 * what it finds. An empty list means nothing is sold: every tool is "not
 * available yet".
 */
export function improveAvailable(tool: ImproveTool, available: readonly string[] | null): boolean {
  return available === null || available.includes(tool);
}

/** A well-formed project id from the address, else null. */
export function parseIdParam(v: unknown): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && isUuid(s) ? s : null;
}

/** A navigation hint only. The editor checks the saved clip's source and trim before selecting it. */
export interface ClipReturnTarget { id: string; source: string; inS: number; outS: number; offsetMs?: number }

function setClipParams(q: URLSearchParams, target: ClipReturnTarget) {
  q.set("source", target.source);
  q.set("clip", [target.id, target.inS, target.outS].join(":"));
  if (target.offsetMs && Number.isSafeInteger(target.offsetMs) && target.offsetMs > 0) q.set("offset", String(target.offsetMs));
}

export function parseClipReturnTarget(value: unknown, source: unknown, offset?: unknown): ClipReturnTarget | null {
  if (typeof value !== "string" || typeof source !== "string" || !isUuid(source)) return null;
  const parts = /^([A-Za-z0-9_-]{1,64}):(\d{1,10}(?:\.\d{1,3})?):(\d{1,10}(?:\.\d{1,3})?)$/.exec(value);
  if (!parts || Number(parts[3]) <= Number(parts[2])) return null;
  const offsetMs = typeof offset === "string" && /^[1-9]\d{0,9}$/.test(offset) ? Number(offset) : undefined;
  return { id: parts[1], source, inS: Number(parts[2]), outS: Number(parts[3]), ...(offsetMs ? { offsetMs } : {}) };
}

export function editorReturnHref(projectId: string, target?: ClipReturnTarget | null): string {
  const q = new URLSearchParams();
  if (target) setClipParams(q, target);
  return `/editor/${projectId}${q.size ? `?${q}` : ""}`;
}

/** The editor link that offers a finished result for the project ("Add to project"). */
export function editorAddHref(projectId: string, assetId: string, target?: ClipReturnTarget | null, segmentOnly = false): string | null {
  if (!isUuid(projectId) || !isUuid(assetId)) return null;
  const q = new URLSearchParams({ add: assetId });
  if (target) setClipParams(q, target);
  if (segmentOnly) q.set("segment", "1");
  return `/editor/${projectId}?${q.toString()}`;
}

export function editorCutParams(project: string, target: ClipReturnTarget) {
  return {
    editor_cut: `${project}:${target.id}`,
    source_asset_id: target.source,
    source_range_ms: [Math.round(target.inS * 1000), Math.round(target.outS * 1000)],
  };
}

/** An acknowledgement or progress read must still describe the cut the person submitted. */
export function sameVideoCut(job: StudioJob, params: Record<string, unknown>): boolean {
  const asked = params.source_range_ms;
  const got = job.params.source_range_ms;
  return job.capability === "video_edit" && isSourceRange(asked) && isSourceRange(got) &&
    got[0] === asked[0] && got[1] === asked[1] && job.params.source_asset_id === params.source_asset_id &&
    job.params.editor_cut === params.editor_cut;
}

/** Open the completed job's own cut. Carry the playhead only when it belongs to that exact trim. */
export function completedCutHref(job: StudioJob, project?: string | null, target?: ClipReturnTarget | null): string | null {
  if (job.capability !== "video_edit" || job.status !== "completed") return null;
  const { editor_cut, source_asset_id: source, source_range_ms: range } = job.params;
  const origin = parseEditorCut(editor_cut);
  const asset = job.result_asset_ids[0];
  if (!origin || !isUuid(source) || !isSourceRange(range) || !asset) return null;
  const sameCut = project === origin.project && target?.id === origin.clip && target.source === source &&
    Math.round(target.inS * 1000) === range[0] && Math.round(target.outS * 1000) === range[1];
  return editorAddHref(origin.project, asset, {
    id: origin.clip, source, inS: range[0] / 1000, outS: range[1] / 1000,
    offsetMs: sameCut ? target.offsetMs : undefined,
  }, true);
}

/** The capabilities, as the registry lists them, that the menu can offer (for the server read). */
export function sellableToolList(capabilities: readonly string[]): string[] {
  const known = new Set<string>([...IMPROVE_STUDIO_TOOLS, "captions"]);
  return [...new Set(capabilities)].filter((c) => known.has(c));
}
