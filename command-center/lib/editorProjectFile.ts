import { docBytes, MAX_DOC_BYTES, validateTimeline, type TimelineDoc } from "@/lib/editor";

export const PROJECT_FILE_FORMAT = "nightshift-timeline-v1";
// A compact native document and the small wrapper written by this exporter.
export const MAX_PROJECT_FILE_BYTES = MAX_DOC_BYTES + 4096;

export interface EditorProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  projectId: string;
  rev: number;
  doc: TimelineDoc;
}

export function parseProjectFile(value: unknown, projectId: string): EditorProjectFile | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const file = value as Record<string, unknown>;
  if (file.format !== PROJECT_FILE_FORMAT || file.projectId !== projectId ||
    typeof file.rev !== "number" || !Number.isSafeInteger(file.rev) || file.rev < 1 ||
    !file.doc || docBytes(file.doc) > MAX_DOC_BYTES || validateTimeline(file.doc).length) return null;
  return { format: PROJECT_FILE_FORMAT, projectId, rev: file.rev, doc: file.doc as TimelineDoc };
}

/** JSONB may return fields in a different order. Arrays keep their order, including the order of tracks and clips. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(k => Object.hasOwn(right, k) && sameValue(left[k], right[k]));
}

export function changedTimelineFields(current: TimelineDoc, incoming: TimelineDoc) {
  const fields = ["width", "height", "fps", "tracks", "captions", "overlays", "shapes", "film_mix"] as const;
  return fields.filter(field => !sameValue(current[field], incoming[field]));
}
