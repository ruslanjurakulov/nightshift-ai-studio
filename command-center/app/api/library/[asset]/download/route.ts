import { NextResponse } from "next/server";
import { constants, createReadStream } from "node:fs";
import { open, stat, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { createClient, getUser } from "@/lib/supabase/server";
import { assetFilePath, mediaDir, mediaUrlSecret, parseRange, signedMediaPath } from "@/lib/server/media";
import {
  MEDIA_ASSET_COLUMNS,
  coerceAssets,
  mapMediaError,
  parseMediaId,
  variantContentType,
  type MediaAsset,
} from "@/lib/media";
import {
  CAPTIONS_FILE_MAX_BYTES,
  attachmentDisposition,
  downloadFileName,
  exportCues,
  downloadRefusal,
  filmCaptionsPointer,
  isFilmCaptionsOf,
  parseDownloadVariant,
  readOrgProvenance,
  previewVariantFor,
  vttToSrt,
} from "@/lib/libraryDownload";
import { buildSrt, buildVtt } from "@/lib/captions";
import { getDictionary } from "@/lib/i18n/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = "private, no-store";

const esc = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/**
 * A refusal. To a fetch (the panel's one-byte check) it is the JSON word. To a
 * tab the browser opened itself (Preview, a pasted link) it is one sentence in
 * the reader's language and a way back. A raw {"error":"…"} page is a dead end.
 */
async function refuse(request: Request, error: string, status: number) {
  const headers = { "Cache-Control": NO_STORE, "X-Content-Type-Options": "nosniff" };
  if (request.headers.get("sec-fetch-mode") !== "navigate")
    return NextResponse.json({ error }, { status, headers });
  const { locale, t } = await getDictionary();
  const td = t.assetDownload;
  const reason = downloadRefusal(status, error);
  const link =
    reason === "unauthorized"
      ? `<a href="/login?next=${encodeURIComponent("/all-channels/library")}">${esc(td.signIn)}</a>`
      : `<a href="/all-channels/library">${esc(td.backToLibrary)}</a>`;
  const html = `<!doctype html><html lang="${esc(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nightshift</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;color:#1b1b1f;background:#fff}@media (prefers-color-scheme:dark){body{color:#ececf1;background:#111114}a{color:#a5b4fc}}a{display:inline-block;min-height:44px;line-height:44px}</style></head><body><p>${esc(td.errors[reason])}</p><p>${link}</p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      ...headers,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    },
  });
}

/** The workspace and provenance of a row: what ties a film master to its captions file. */
const FILM_CAPTIONS_COLUMNS = "org_id, provenance";

/** One subtitle answer for both sources of captions, so their headers can never drift apart. */
function subtitleAttachment(body: string, asset: MediaAsset, format: "srt" | "vtt") {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": format === "vtt" ? "text/vtt; charset=utf-8" : "application/x-subrip; charset=utf-8",
      "Content-Disposition": attachmentDisposition(downloadFileName({ ...asset, width: null, height: null }, format)),
      "Cache-Control": NO_STORE,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * A film master's captions: the WebVTT file film_assembly stored next to it
 * (provenance `captions_asset_id`), served as SubRip like an export's.
 *
 * The file's row is read under the same session as the master, so RLS answers
 * for its workspace and its deletion, and then it must agree with the master
 * (isFilmCaptionsOf). Anything short of that is "no captions", never another
 * file. A row read that failed is read_failed (asking again may work). A file
 * that is oversized, not WebVTT or does not parse is captions_unreadable: it
 * stays that way, so no "Try again" is offered, and no part of it is served.
 */
async function filmCaptions(
  request: Request,
  supabase: NonNullable<Awaited<ReturnType<typeof createClient>>>,
  master: MediaAsset,
  masterRow: unknown,
): Promise<Response> {
  const own = readOrgProvenance(masterRow);
  const capId = filmCaptionsPointer(own.provenance);
  if (!capId || capId === master.id) return refuse(request, "no_captions", 404);
  const { data, error } = await supabase
    .from("media_assets")
    .select(`${MEDIA_ASSET_COLUMNS}, ${FILM_CAPTIONS_COLUMNS}`)
    .eq("id", capId)
    .maybeSingle();
  if (error) {
    // An expired session is a sign-in, a refusal is a refusal: neither is a server fault (rule 6).
    if (error.code === "PGRST301" || error.code === "PGRST303") return refuse(request, "unauthorized", 401);
    const mapped = mapMediaError(error);
    return mapped.error === "failed" ? refuse(request, "read_failed", 502) : refuse(request, mapped.error, mapped.status);
  }
  const cap = coerceAssets(data ? [data] : [])[0];
  const capRow = readOrgProvenance(data);
  if (
    !cap ||
    cap.id !== capId ||
    !isFilmCaptionsOf(own, { org_id: capRow.org_id, kind: cap.kind, mime: cap.mime, provenance: capRow.provenance })
  )
    return refuse(request, "no_captions", 404);

  const dir = mediaDir();
  if (!dir) return refuse(request, "media_unavailable", 503);
  const file = assetFilePath(dir, cap.id, "original");
  if (!file) return refuse(request, "bad_request", 400);
  const read = await readCaptionsFile(file);
  if (!read.ok) {
    if (read.error === "gone") return refuse(request, "gone", 410);
    return refuse(request, read.error, 502);
  }
  const srt = vttToSrt(read.bytes);
  if (!srt) return refuse(request, "captions_unreadable", 502);
  return subtitleAttachment(srt, master, "srt");
}

type CaptionsFileRead =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; error: "gone" | "captions_unreadable" | "read_failed" };

/**
 * The captions file's bytes, read through one descriptor: opened without
 * following a symlink, checked with fstat on that same descriptor (so the file
 * checked is the file read), and read into a fixed buffer one byte larger than
 * the cap, so a file that grew after the check is still refused, never
 * truncated. Only "it is not there" is gone; a permission or I/O error is a
 * failed read, which asking again may fix.
 */
async function readCaptionsFile(file: string): Promise<CaptionsFileRead> {
  let fh: FileHandle;
  try {
    // O_NONBLOCK: a FIFO planted in its place must not hang the request in open(); fstat then refuses it.
    fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, error: "gone" };
    // film_assembly writes a regular file; a symlink in its place is not a captions file we can stand behind.
    if (code === "ELOOP") return { ok: false, error: "captions_unreadable" };
    return { ok: false, error: "read_failed" };
  }
  try {
    const s = await fh.stat();
    if (!s.isFile()) return { ok: false, error: "gone" };
    if (s.size > CAPTIONS_FILE_MAX_BYTES) return { ok: false, error: "captions_unreadable" };
    const buf = Buffer.alloc(CAPTIONS_FILE_MAX_BYTES + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    if (n > CAPTIONS_FILE_MAX_BYTES) return { ok: false, error: "captions_unreadable" };
    return { ok: true, bytes: buf.subarray(0, n) };
  } catch {
    return { ok: false, error: "read_failed" };
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/**
 * GET /api/library/{asset}/download?variant=original|preview|captions
 *
 * The stable address of one file of a library asset (docs/EXPORT_DOWNLOADS.md).
 * The asset row is read under the caller's own session first. RLS returns it
 * only to a member of its organization and only while it is not deleted, so
 * another tenant's id gets the same 404 as a made-up one.
 *
 * - original: the master itself, streamed from the media volume as an
 *   attachment. This is not a signed bearer link: a forwarded URL is worth
 *   nothing without the session.
 * - preview: a 303 to a freshly signed link of the preview copy (the 480p
 *   proxy), so a <video> keeps its range requests. When there is no preview
 *   the answer says so. The original is never substituted, or "Preview" and
 *   "Download original" would quietly be the same file.
 * - captions: the SRT of the captions the export was rendered with
 *   (editor_exports.doc, the revision as asked for). Film sidecar exports can also supply a WebVTT
 *   attachment when pinned to the completed export id. When no export made the
 *   asset and it is a film master, the SRT of the film's own captions file
 *   (provenance captions_asset_id, read under the same session and checked
 *   against the master).
 *
 * Read-only: nothing here renders, queues, charges or writes a row.
 */
export async function GET(request: Request, { params }: { params: Promise<{ asset: string }> }) {
  const user = await getUser();
  if (!user) return refuse(request, "unauthorized", 401);
  const { asset: raw } = await params;
  const id = parseMediaId(raw);
  const paramsIn = new URL(request.url).searchParams;
  const variant = parseDownloadVariant(paramsIn.get("variant"));
  const rawExport = paramsIn.get("export");
  const exportId = parseMediaId(rawExport);
  const format = paramsIn.get("format") ?? "srt";
  if (variant === "captions" && ((rawExport !== null && !exportId) || !["srt", "vtt"].includes(format) || (format === "vtt" && !exportId)))
    return refuse(request, "bad_request", 400);
  if (!id || !variant) return refuse(request, "bad_request", 400);

  const supabase = await createClient();
  if (!supabase) return refuse(request, "not_configured", 503);
  // The captions variant also reads the workspace and the provenance: a film master names its captions file there.
  const columns = variant === "captions" ? `${MEDIA_ASSET_COLUMNS}, ${FILM_CAPTIONS_COLUMNS}` : MEDIA_ASSET_COLUMNS;
  const { data, error } = await supabase.from("media_assets").select(columns).eq("id", id).maybeSingle();
  if (error) {
    const mapped = mapMediaError(error);
    return refuse(request, mapped.error, mapped.status);
  }
  const asset = coerceAssets(data ? [data] : [])[0];
  if (!asset) return refuse(request, "not_found", 404);

  if (variant === "captions") {
    let query = supabase.from("editor_exports")
      .select("captions:doc->captions, caption_mode:doc->film_mix->>caption_mode")
      .eq("asset_id", id)
      .eq("status", "done");
    if (exportId) query = query.eq("id", exportId);
    if (format === "vtt") query = query.eq("film_mix_authorized", true);
    const { data: exp, error: expError } = await query
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    // A failed read is not "no captions": say it could not be read.
    if (expError) return refuse(request, "read_failed", 502);
    // No export made this asset: it may be a film master, whose captions are a library file of their own (S4 G3).
    // Only on the unpinned address: a request pinned to an export id asks for that export, and its absence is
    // "no captions", never a different file. (format=vtt is always pinned, so this path is always SRT.)
    if (!exp && !exportId) return filmCaptions(request, supabase, asset, data);
    const snapshot = exp as { captions?: unknown; caption_mode?: unknown } | null;
    if (format === "vtt" && snapshot?.caption_mode !== "sidecar" && snapshot?.caption_mode !== "both")
      return refuse(request, "no_captions", 404);
    const cues = exportCues(snapshot?.captions);
    if (cues.length === 0) return refuse(request, "no_captions", 404);
    const subtitles = format === "vtt" ? buildVtt(cues) : buildSrt(cues);
    if (!subtitles.trim() || subtitles.trim() === "WEBVTT") return refuse(request, "no_captions", 404);
    return subtitleAttachment(subtitles, asset, format === "vtt" ? "vtt" : "srt");
  }

  const dir = mediaDir();
  if (!dir) return refuse(request, "media_unavailable", 503);

  if (variant === "preview") {
    const secret = mediaUrlSecret();
    if (!secret) return refuse(request, "media_unavailable", 503);
    const pv = previewVariantFor(asset);
    if (!pv) return refuse(request, "no_preview", 404);
    const location = signedMediaPath(secret, asset.id, pv, asset.mime);
    return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": NO_STORE } });
  }

  const file = assetFilePath(dir, asset.id, "original");
  const type = variantContentType("original", asset.mime);
  if (!file || !type) return refuse(request, "bad_request", 400);
  let size: number;
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error("not a file");
    size = s.size;
  } catch {
    // The row is live but the file was purged, or never written.
    return refuse(request, "gone", 410);
  }

  const headers: Record<string, string> = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Content-Disposition": attachmentDisposition(downloadFileName(asset)),
    "Cache-Control": NO_STORE,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  const range = parseRange(request.headers.get("range"), size);
  if (range === "invalid")
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  headers["Content-Length"] = String(size === 0 ? 0 : end - start + 1);
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  if (size === 0) return new Response(null, { status: 200, headers });
  const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;
  return new Response(body, { status: range ? 206 : 200, headers });
}
