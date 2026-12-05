import "server-only";
import { createClient } from "@/lib/supabase/server";
import { MEDIA_ASSET_COLUMNS, coerceAssets, parseMediaId } from "@/lib/media";
import { mediaDir, mediaUrlSecret, signedMediaPath, withUrls } from "@/lib/server/media";
import { previewVariantFor } from "@/lib/libraryDownload";
import { multiRatioExportEnabled } from "@/lib/multiRatioExport/flag";
import { hiresExportEnabled } from "@/lib/hiresExport/flag";
import {
  EDITOR_EXPORT_COLUMNS,
  EDITOR_EXPORT_FRAME_COLUMNS,
  EDITOR_PROJECT_COLUMNS,
  EDITOR_PROJECT_LIST_COLUMNS,
  coerceExports,
  docAssetIds,
  type EditorAsset,
  type EditorExport,
  type TimelineDoc,
} from "@/lib/editor";

/**
 * The video editor's server half (migration 0054): reads under the signed-in
 * user's own session, so RLS returns this organization's projects, exports
 * and files and nothing else — never the service key.
 *
 * Previews are the library's signed links (the 480p proxy of a video), the
 * same ten-minute links the library page hands out; the editor asks for fresh
 * ones when a link has expired.
 */

export interface EditorProjectSummary {
  id: string;
  title: string;
  rev: number;
  updatedAt: string | null;
}

export interface EditorProjectData {
  id: string;
  orgId: string;
  title: string;
  rev: number;
  doc: TimelineDoc;
  filmSource?: { url: string; matchesImport: boolean };
  updatedAt: string | null;
  exports: EditorExport[];
  /** The files the document uses and the finished exports, by id, with preview links. */
  assets: Record<string, EditorAsset>;
  /** May an export be asked in another frame here? True only while NIGHTSHIFT_MULTI_RATIO_EXPORT is on AND the
   *  database has migration 0129 (the frame columns could be read). False = the editor offers the plain export only. */
  multiRatio: boolean;
  /** Are the paid 1440p / 4K sizes offered in that picker? NIGHTSHIFT_HIRES_EXPORT on, on top of `multiRatio`
   *  (migration 0132). Before 0132 is applied the quote answers "not available" and nothing paid can be confirmed. */
  hires: boolean;
}

export type EditorRead<T> =
  | { state: "ok"; value: T }
  | { state: "not_available" }
  | { state: "not_found" }
  | { state: "read_failed" };

/** "This table does not exist": 0054 is not applied. */
function isMissing(
  e: { code?: string; message?: string } | null | undefined,
): boolean {
  return Boolean(
    e &&
    (e.code === "42P01" ||
      e.code === "PGRST205" ||
      /does not exist|could not find the table/i.test(e.message ?? "")),
  );
}

/** "This column does not exist": the frame columns of 0129 are not there yet. */
function isMissingColumn(
  e: { code?: string; message?: string } | null | undefined,
): boolean {
  return Boolean(
    e &&
    (e.code === "42703" ||
      e.code === "PGRST204" ||
      /column .* does not exist|could not find the .* column/i.test(e.message ?? "")),
  );
}

function toEditorAssets(rows: unknown): Record<string, EditorAsset> {
  const secret = mediaUrlSecret();
  const served = mediaDir() !== null;
  const out: Record<string, EditorAsset> = {};
  for (const a of coerceAssets(rows)) {
    if (a.kind !== "video" && a.kind !== "image" && a.kind !== "audio")
      continue;
    const u = withUrls(a, secret, served);
    out[a.id] = {
      id: a.id,
      kind: a.kind,
      name: a.name,
      durationS: a.durationS,
      width: a.width,
      height: a.height,
      // For a video the proxy (what a browser can play); null when the host
      // cannot serve files — the editor says so instead of a broken player.
      viewUrl: u.viewUrl,
      thumbUrl: u.thumbUrl,
      preview: previewVariantFor(a) !== null,
    };
  }
  return out;
}

export async function loadEditorProjects(
  orgId: string,
): Promise<EditorRead<EditorProjectSummary[]>> {
  const supabase = await createClient();
  if (!supabase || !parseMediaId(orgId)) return { state: "not_available" };
  try {
    const { data, error } = await supabase
      .from("editor_projects")
      .select(EDITOR_PROJECT_LIST_COLUMNS)
      .eq("org_id", orgId)
      .order("updated_at", { ascending: false })
      .limit(100);
    if (error)
      return isMissing(error)
        ? { state: "not_available" }
        : { state: "read_failed" };
    const rows = Array.isArray(data)
      ? (data as unknown as Record<string, unknown>[])
      : [];
    return {
      state: "ok",
      value: rows
        .filter((r) => typeof r.id === "string" && typeof r.title === "string")
        .map((r) => ({
          id: r.id as string,
          title: r.title as string,
          rev: Number(r.rev) || 1,
          updatedAt: typeof r.updated_at === "string" ? r.updated_at : null,
        })),
    };
  } catch {
    return { state: "read_failed" };
  }
}

/** The organization's audio files a project can use as music or a sound
 *  effect (newest first). Only files with a known length: a sound is placed
 *  and trimmed in seconds of its file. */
export async function loadEditorSounds(
  orgId: string,
): Promise<EditorRead<EditorAsset[]>> {
  return loadEditorFiles(orgId, "audio");
}

/** The organization's pictures a project can lay over the video as an overlay
 *  (newest first). A picture has no length, so none is required. */
export async function loadEditorImages(
  orgId: string,
): Promise<EditorRead<EditorAsset[]>> {
  return loadEditorFiles(orgId, "image");
}

/** The organization's videos a project can start from or add (newest first). */
export async function loadEditorVideos(
  orgId: string,
): Promise<EditorRead<EditorAsset[]>> {
  return loadEditorFiles(orgId, "video");
}

async function loadEditorFiles(
  orgId: string,
  kind: "video" | "audio" | "image",
): Promise<EditorRead<EditorAsset[]>> {
  const supabase = await createClient();
  if (!supabase || !parseMediaId(orgId)) return { state: "not_available" };
  try {
    const { data, error } = await supabase
      .from("media_assets")
      .select(MEDIA_ASSET_COLUMNS)
      .eq("org_id", orgId)
      .eq("kind", kind)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error)
      return isMissing(error)
        ? { state: "not_available" }
        : { state: "read_failed" };
    return {
      state: "ok",
      value: Object.values(toEditorAssets(data)).filter(
        (a) => kind === "image" || (a.durationS ?? 0) > 0,
      ),
    };
  } catch {
    return { state: "read_failed" };
  }
}

export async function loadEditorProject(
  id: string,
): Promise<EditorRead<EditorProjectData>> {
  const supabase = await createClient();
  const pid = parseMediaId(id);
  if (!supabase) return { state: "not_available" };
  if (!pid) return { state: "not_found" };
  try {
    // With the switch off this is the read it always was. With it on, the frame an export was asked in is read too
    // (migration 0129); a database that does not have the columns yet says so, and the editor then offers the plain
    // export only, instead of failing to open.
    const wantFrames = multiRatioExportEnabled();
    const readExports = async (columns: string) => {
      const select = (fields: string) => supabase
        .from("editor_exports")
        .select(fields)
        .eq("project_id", pid)
        .order("created_at", { ascending: false })
        .limit(10);
      const result = await select(`${columns}, film_mix_authorized`);
      // Before 0257 a saved caption track can still be downloaded as SRT. Keep any
      // supported frame columns; the caller handles missing 0129 columns separately.
      if (isMissingColumn(result.error) && !/frame_(preset|width|height)/i.test(result.error?.message ?? ""))
        return select(columns);
      return result;
    };
    const [project, firstExports] = await Promise.all([
      supabase
        .from("editor_projects")
        .select(EDITOR_PROJECT_COLUMNS)
        .eq("id", pid)
        .maybeSingle(),
      readExports(wantFrames ? EDITOR_EXPORT_FRAME_COLUMNS : EDITOR_EXPORT_COLUMNS),
    ]);
    let exports = firstExports;
    let multiRatio = wantFrames;
    if (wantFrames && isMissingColumn(firstExports.error)) {
      exports = await readExports(EDITOR_EXPORT_COLUMNS);
      multiRatio = false;
    }
    if (project.error)
      return isMissing(project.error)
        ? { state: "not_available" }
        : { state: "read_failed" };
    // Another organization's project and a made-up id read the same: RLS returns no row.
    if (!project.data) return { state: "not_found" };
    if (exports.error) return { state: "read_failed" };
    const row = project.data as unknown as Record<string, unknown>;
    const doc = row.doc as TimelineDoc;
    // Only the private import record may identify the approved Film master.
    const source = doc?.film_mix ? await supabase.rpc("get_editor_film_source", { p_org: row.org_id, p_project: pid }) : null;
    const sourceId = !source?.error ? parseMediaId(source?.data?.master_asset_id) : null;
    let filmSource: EditorProjectData["filmSource"];
    const exportRows = coerceExports(exports.data);
    const ids = [
      ...new Set([
        ...docAssetIds(doc),
        ...(sourceId ? [sourceId] : []),
        ...exportRows
          .map((e) => e.assetId)
          .filter((x): x is string => Boolean(x)),
      ]),
    ]
      .map((x) => parseMediaId(x))
      .filter((x): x is string => Boolean(x));
    let assets: Record<string, EditorAsset> = {};
    if (ids.length) {
      const files = supabase.from("media_assets").select(MEDIA_ASSET_COLUMNS).in("id", ids).is("deleted_at", null);
      const read = await (doc?.film_mix ? files.eq("org_id", row.org_id) : files);
      if (read.error) return { state: "read_failed" };
      assets = toEditorAssets(read.data);
      if (sourceId && mediaDir()) {
        const master = coerceAssets(read.data).find(a => a.id === sourceId && a.kind === "video");
        const secret = mediaUrlSecret();
        if (master && secret) filmSource = {
          url: signedMediaPath(secret, master.id, "original", master.mime),
          matchesImport: source?.data?.matches_import === true && source.data.project_rev === row.rev,
        };
      }
    }
    return {
      state: "ok",
      value: {
        id: pid,
        orgId: String(row.org_id),
        title: String(row.title),
        rev: Number(row.rev) || 1,
        doc,
        ...(filmSource ? { filmSource } : {}),
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
        exports: exportRows,
        assets,
        multiRatio,
        hires: multiRatio && hiresExportEnabled(),
      },
    };
  } catch {
    return { state: "read_failed" };
  }
}

/**
 * The kind of every file a document names, as the caller's own session can
 * read them (RLS: live files of the caller's organizations). An id missing
 * from the answer is not available to this person. null = the read failed.
 */
export async function readDocAssetKinds(
  ids: readonly string[],
): Promise<Record<string, string> | null> {
  const clean = ids
    .map((x) => parseMediaId(x))
    .filter((x): x is string => Boolean(x));
  if (!clean.length) return {};
  const supabase = await createClient();
  if (!supabase) return null;
  try {
    const { data, error } = await supabase
      .from("media_assets")
      .select("id, kind")
      .in("id", clean)
      .is("deleted_at", null);
    if (error || !Array.isArray(data)) return null;
    const out: Record<string, string> = {};
    for (const r of data as { id?: unknown; kind?: unknown }[])
      if (typeof r.id === "string" && typeof r.kind === "string")
        out[r.id.toLowerCase()] = r.kind;
    return out;
  } catch {
    return null;
  }
}

/** One video of the caller's organization, for a new project's first clip (RLS decides). */
export async function readEditorVideo(
  orgId: string,
  assetId: string,
): Promise<EditorAsset | null> {
  const supabase = await createClient();
  const aid = parseMediaId(assetId);
  if (!supabase || !aid || !parseMediaId(orgId)) return null;
  const { data, error } = await supabase
    .from("media_assets")
    .select(MEDIA_ASSET_COLUMNS)
    .eq("id", aid)
    .eq("org_id", orgId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !data) return null;
  const a = toEditorAssets([data])[aid];
  return a && a.kind === "video" ? a : null;
}

/**
 * One video, picture or sound of the given organization, read under the
 * caller's own session (RLS) AND pinned to that organization: a person who
 * belongs to two organizations can read both organizations' files, so the
 * `org_id` filter is what keeps a file of one out of the other's project.
 * Another organization's file, a deleted one and a made-up id all read null.
 */
export async function readEditorAsset(
  orgId: string,
  assetId: string,
): Promise<EditorAsset | null> {
  const supabase = await createClient();
  const aid = parseMediaId(assetId);
  if (!supabase || !aid || !parseMediaId(orgId)) return null;
  const { data, error } = await supabase
    .from("media_assets")
    .select(MEDIA_ASSET_COLUMNS)
    .eq("id", aid)
    .eq("org_id", orgId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !data) return null;
  return toEditorAssets([data])[aid] ?? null;
}
