import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAPTIONS_FILE_MAX_BYTES,
  canRetryDownload,
  downloadRefusal,
  filmCaptionsPointer,
  isFilmCaptionsOf,
  vttCues,
  vttToSrt,
} from "@/lib/libraryDownload";

/**
 * S4 G3: a film master has no editor export, so `?variant=captions` used to be
 * 404 no_captions and the person could not take the film's subtitles with it.
 * The master's provenance names its captions file (film_assembly), and the
 * route now serves that file as SRT, but only when the file's own row, read
 * under the same session, agrees that it is this film's captions.
 */

const ORG = "0a0a0a0a-1111-4222-8333-444444444444";
const OTHER_ORG = "0b0b0b0b-1111-4222-8333-444444444444";
const SEG = "5e5e5e5e-1111-4222-8333-444444444444";
const OTHER_SEG = "5f5f5f5f-1111-4222-8333-444444444444";
const FILM = "f1f1f1f1-1111-4222-8333-444444444444";
const SHA = "a".repeat(64);

const MASTER = "aaaaaaaa-2222-4222-8333-444444444444";
const VTT = "bbbbbbbb-2222-4222-8333-444444444444";
const FOREIGN_VTT = "cccccccc-2222-4222-8333-444444444444"; // another workspace's: RLS returns no row
const WRONG_SEG_VTT = "dddddddd-2222-4222-8333-444444444444";
const NOT_CAPTION = "eeeeeeee-2222-4222-8333-444444444444";
const BROKEN_VTT = "ffffffff-2222-4222-8333-444444444444";
const PURGED_VTT = "abababab-2222-4222-8333-444444444444";

const h = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>>,
  failIds: new Map<string, { message: string; code: string }>(),
  exports: {} as Record<string, unknown>,
  selects: [] as string[],
  /** Bytes asked of an opened file, and an errno the next open() of a captions file should fail with. */
  readCalls: 0,
  openErrno: null as string | null,
  rpc: vi.fn(),
  writes: vi.fn(),
  from: vi.fn(),
}));

vi.mock("server-only", () => ({}));
// The route's only file reads go through open(); this counts them and can make an open fail like the disk would.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof actual.open = async (...args: Parameters<typeof actual.open>) => {
    if (h.openErrno) throw Object.assign(new Error(h.openErrno), { code: h.openErrno });
    const fh = await actual.open(...args);
    const read = fh.read.bind(fh) as (...a: unknown[]) => unknown;
    (fh as unknown as { read: unknown }).read = (...a: unknown[]) => {
      h.readCalls++;
      return read(...a);
    };
    return fh;
  };
  return { ...actual, default: { ...actual, open }, open };
});
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("@/lib/supabase/server", () => ({
  getUser: async () => ({ id: "u-1" }),
  createClient: async () => ({ from: h.from, rpc: h.rpc }),
}));

/** PostgREST under RLS: only the caller's workspace's rows exist; no film master has an editor export. */
function table(name: string) {
  const filters: Record<string, unknown> = {};
  const q = {
    select: (cols: string) => {
      if (name === "media_assets") h.selects.push(cols);
      return q;
    },
    eq: (col: string, v: unknown) => {
      filters[col] = v;
      return q;
    },
    order: () => q,
    limit: () => q,
    insert: (...a: unknown[]) => h.writes(name, "insert", ...a),
    update: (...a: unknown[]) => h.writes(name, "update", ...a),
    upsert: (...a: unknown[]) => h.writes(name, "upsert", ...a),
    delete: (...a: unknown[]) => h.writes(name, "delete", ...a),
    maybeSingle: async () => {
      if (name === "media_assets") {
        const id = String(filters.id);
        const fail = h.failIds.get(id);
        if (fail) return { data: null, error: fail };
        return { data: h.rows[id] ?? null, error: null };
      }
      if (name === "editor_exports") {
        const c = h.exports[String(filters.asset_id)];
        return { data: c === undefined ? null : c, error: null };
      }
      return { data: null, error: null };
    },
  };
  return q;
}

const { GET } = await import("../app/api/library/[asset]/download/route");

const media = mkdtempSync(join(tmpdir(), "ns-film-captions-"));
function put(id: string, body: string | Buffer) {
  const d = join(media, id.slice(0, 2), id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "original"), body);
}

// Exactly what film_assembly.vtt_text writes: the SRT's cue numbers kept as identifiers.
const FILM_VTT = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.500\nThe river\n\n2\n00:00:02.500 --> 00:00:05.000\nruns west\n";
put(VTT, FILM_VTT);
put(WRONG_SEG_VTT, FILM_VTT);
put(NOT_CAPTION, FILM_VTT);
put(BROKEN_VTT, "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.500\nThe river\n\n2\n00:00:02,500 -> 00:00:05.000\nruns west\n");

const prov = (extra: Record<string, unknown> = {}) => ({
  film_segment_id: SEG,
  film_id: FILM,
  cut_sha256: SHA,
  tool: "film_assembly",
  ...extra,
});

function master(captionsAssetId: unknown, extra: Record<string, unknown> = {}) {
  return {
    id: MASTER,
    org_id: ORG,
    kind: "video",
    mime: "video/mp4",
    bytes: 4096,
    width: 1920,
    height: 1080,
    duration_s: 5,
    source: "generated",
    original_name: "film.mp4",
    variants: ["thumb", "proxy"],
    version: 1,
    created_at: "2026-11-20T10:00:00Z",
    provenance: prov({ captions_asset_id: captionsAssetId }),
    ...extra,
  };
}

function caption(id: string, extra: Record<string, unknown> = {}, p: Record<string, unknown> = {}) {
  return {
    id,
    org_id: ORG,
    kind: "caption",
    mime: "text/vtt",
    bytes: FILM_VTT.length,
    width: null,
    height: null,
    duration_s: null,
    source: "generated",
    original_name: "captions.vtt",
    variants: [],
    version: 1,
    created_at: "2026-11-20T10:00:00Z",
    provenance: prov({ role: "captions", ...p }),
    ...extra,
  };
}

function get(id = MASTER, headers: Record<string, string> = {}, method = "GET") {
  return GET(new Request(`https://nightshift.test/api/library/${id}/download?variant=captions`, { headers, method }), {
    params: Promise.resolve({ asset: id }),
  });
}

async function refusal(res: Response) {
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  process.env.NIGHTSHIFT_MEDIA_DIR = media;
  h.rows = {
    [MASTER]: master(VTT),
    [VTT]: caption(VTT),
    [WRONG_SEG_VTT]: caption(WRONG_SEG_VTT, {}, { film_segment_id: OTHER_SEG }),
    [NOT_CAPTION]: caption(NOT_CAPTION, { kind: "audio", mime: "audio/mpeg" }),
    [BROKEN_VTT]: caption(BROKEN_VTT),
    [PURGED_VTT]: caption(PURGED_VTT),
  };
  h.failIds = new Map();
  h.exports = {};
  h.selects = [];
  h.readCalls = 0;
  h.openErrno = null;
  h.rpc.mockReset();
  h.writes.mockReset();
  h.from.mockReset().mockImplementation((name: string) => table(name));
});
const MEDIA_DIR_BEFORE = process.env.NIGHTSHIFT_MEDIA_DIR;
afterAll(() => {
  // Other files in the same worker must not inherit this test's media dir.
  if (MEDIA_DIR_BEFORE === undefined) delete process.env.NIGHTSHIFT_MEDIA_DIR;
  else process.env.NIGHTSHIFT_MEDIA_DIR = MEDIA_DIR_BEFORE;
  rmSync(media, { recursive: true, force: true });
});

describe("a film master's captions download", () => {
  it("is the film's captions file as an SRT attachment, renumbered, with decimal commas", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-subrip; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="film\.srt"/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe(
      "1\n00:00:00,000 --> 00:00:02,500\nThe river\n\n2\n00:00:02,500 --> 00:00:05,000\nruns west\n",
    );
    // Both rows were read as the member, and nothing was written or called.
    expect(h.selects.every((c) => c.includes("org_id") && c.includes("provenance"))).toBe(true);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.writes).not.toHaveBeenCalled();
  });

  it("another workspace's captions file (RLS returns no row) is no captions, not its bytes", async () => {
    put(FOREIGN_VTT, "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nsecret\n");
    h.rows[MASTER] = master(FOREIGN_VTT);
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("a row of another workspace, were RLS ever to return it, is still refused", async () => {
    h.rows[VTT] = caption(VTT, { org_id: OTHER_ORG });
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("another film's captions file (a different film_segment_id) is refused", async () => {
    h.rows[MASTER] = master(WRONG_SEG_VTT);
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("another cut's captions of the same segment are refused", async () => {
    h.rows[VTT] = caption(VTT, {}, { cut_sha256: "b".repeat(64) });
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("a row that is not a caption is refused, even with matching provenance", async () => {
    h.rows[MASTER] = master(NOT_CAPTION);
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("a captions_asset_id that is not a canonical uuid is no captions, and is never looked up", async () => {
    for (const bad of ["../../etc/passwd", `${VTT}/../../x`, VTT.toUpperCase(), 42, null, { id: VTT }]) {
      h.selects = [];
      h.rows[MASTER] = master(bad);
      expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
      // Only the master was read: the bad value never reached a query or a path.
      expect(h.selects).toHaveLength(1);
    }
  });

  it("an address pinned to an export id never falls through to the film's file", async () => {
    const pinned = await GET(
      new Request(
        `https://nightshift.test/api/library/${MASTER}/download?variant=captions&export=${FILM}&format=srt`,
      ),
      { params: Promise.resolve({ asset: MASTER }) },
    );
    expect(await refusal(pinned)).toEqual({ status: 404, body: { error: "no_captions" } });
    // Only the master was read; the captions row was never asked for.
    expect(h.selects).toHaveLength(1);
  });

  it("a master without a captions pointer is no captions, as before", async () => {
    h.rows[MASTER] = master(undefined);
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("a failed read of the captions row is 502 read_failed (worth another try), never 'no captions'", async () => {
    h.failIds.set(VTT, { message: "boom", code: "XX000" });
    expect(await refusal(await get())).toEqual({ status: 502, body: { error: "read_failed" } });
    expect(canRetryDownload(downloadRefusal(502, "read_failed"))).toBe(true);
  });

  it("a captions-row read refused for the session is not reported as a server fault", async () => {
    h.failIds.set(VTT, { message: "JWT expired", code: "PGRST303" });
    expect(await refusal(await get())).toEqual({ status: 401, body: { error: "unauthorized" } });
    h.failIds.set(VTT, { message: "permission denied", code: "42501" });
    expect(await refusal(await get())).toEqual({ status: 403, body: { error: "forbidden" } });
  });

  it("a finished unpinned export beats the film's file: its SRT is served and the captions row is never read", async () => {
    h.exports[MASTER] = { captions: { cues: [{ id: "e", start_s: 0, end_s: 1, text: "from the export" }] } };
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("1\n00:00:00,000 --> 00:00:01,000\nfrom the export\n");
    expect(h.selects).toHaveLength(1);
    expect(h.readCalls).toBe(0);
  });

  it("a caption row in another subtitle type (kind caption, application/x-subrip) is refused", async () => {
    h.rows[VTT] = caption(VTT, { mime: "application/x-subrip" });
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("a caption row not written by film_assembly is refused (0257's rule)", async () => {
    h.rows[VTT] = caption(VTT, {}, { tool: "upload" });
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("a master pointing at itself is no captions, and is not read twice", async () => {
    h.rows[MASTER] = master(MASTER);
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
    expect(h.selects).toHaveLength(1);
  });

  it("an empty org_id on both rows is not 'the same workspace'", async () => {
    h.rows[MASTER] = master(VTT, { org_id: "" });
    h.rows[VTT] = caption(VTT, { org_id: "" });
    expect(await refusal(await get())).toEqual({ status: 404, body: { error: "no_captions" } });
  });

  it("an oversized file is refused from its size alone: no byte of it is read", async () => {
    const BIG = "a1a1a1a1-2222-4222-8333-444444444444";
    put(BIG, Buffer.concat([Buffer.from(FILM_VTT), Buffer.alloc(CAPTIONS_FILE_MAX_BYTES, 0x61)]));
    h.rows[BIG] = caption(BIG);
    h.rows[MASTER] = master(BIG);
    expect(await refusal(await get())).toEqual({ status: 502, body: { error: "captions_unreadable" } });
    expect(h.readCalls).toBe(0);
  });

  it("a directory where the file should be is 410 gone", async () => {
    const DIR = "a2a2a2a2-2222-4222-8333-444444444444";
    mkdirSync(join(media, DIR.slice(0, 2), DIR, "original"), { recursive: true });
    h.rows[DIR] = caption(DIR);
    h.rows[MASTER] = master(DIR);
    expect(await refusal(await get())).toEqual({ status: 410, body: { error: "gone" } });
  });

  it("a FIFO where the file should be is 410 gone, and does not hang the request", async () => {
    const FIFO = "a4a4a4a4-2222-4222-8333-444444444444";
    const d = join(media, FIFO.slice(0, 2), FIFO);
    mkdirSync(d, { recursive: true });
    execFileSync("mkfifo", [join(d, "original")]);
    h.rows[FIFO] = caption(FIFO);
    h.rows[MASTER] = master(FIFO);
    expect(await refusal(await get())).toEqual({ status: 410, body: { error: "gone" } });
  });

  it("a symlink in place of the file is not followed: captions_unreadable, even to a valid WebVTT", async () => {
    const LINK = "a3a3a3a3-2222-4222-8333-444444444444";
    const d = join(media, LINK.slice(0, 2), LINK);
    mkdirSync(d, { recursive: true });
    symlinkSync(join(media, VTT.slice(0, 2), VTT, "original"), join(d, "original"));
    h.rows[LINK] = caption(LINK);
    h.rows[MASTER] = master(LINK);
    expect(await refusal(await get())).toEqual({ status: 502, body: { error: "captions_unreadable" } });
    expect(h.readCalls).toBe(0);
  });

  it("a permission or I/O error is read_failed, never 'gone'", async () => {
    for (const errno of ["EACCES", "EIO", "EMFILE"]) {
      h.openErrno = errno;
      expect(await refusal(await get())).toEqual({ status: 502, body: { error: "read_failed" } });
    }
    for (const errno of ["ENOENT", "ENOTDIR"]) {
      h.openErrno = errno;
      expect(await refusal(await get())).toEqual({ status: 410, body: { error: "gone" } });
    }
  });

  it("HEAD on the captions variant answers like GET: the same status and headers", async () => {
    const res = await get(MASTER, {}, "HEAD");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-subrip; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="film\.srt"/);
    h.rows[MASTER] = master(BROKEN_VTT);
    expect((await get(MASTER, {}, "HEAD")).status).toBe(502);
  });

  it("a malformed captions file is 502 captions_unreadable with no partial body, and offers no Try again", async () => {
    h.rows[MASTER] = master(BROKEN_VTT);
    const res = await get();
    expect(res.status).toBe(502);
    expect(res.headers.get("content-disposition")).toBeNull();
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "captions_unreadable" });
    expect(text).not.toContain("The river");
    const word = downloadRefusal(502, "captions_unreadable");
    expect(word).toBe("captions_unreadable");
    expect(canRetryDownload(word)).toBe(false);
  });

  it("a tab opened on a damaged file gets the sentence that names the fix", async () => {
    h.rows[MASTER] = master(BROKEN_VTT);
    const res = await get(MASTER, { "sec-fetch-mode": "navigate" });
    expect(res.status).toBe(502);
    const html = await res.text();
    expect(html).toContain("The video itself still downloads");
    expect(html).not.toMatch(/start the film again|assemble the film again|try again/i);
    expect(html).not.toContain("Try again");
  });

  it("a captions row whose file was purged is 410 gone", async () => {
    h.rows[MASTER] = master(PURGED_VTT);
    expect(await refusal(await get())).toEqual({ status: 410, body: { error: "gone" } });
  });

  it("a host without the media volume says so (503)", async () => {
    process.env.NIGHTSHIFT_MEDIA_DIR = "/nonexistent/ns-media";
    expect(await refusal(await get())).toEqual({ status: 503, body: { error: "media_unavailable" } });
  });
});

describe("WebVTT to SRT", () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  it("drops the header, NOTE, STYLE and REGION blocks, cue settings and voice tags; keeps <i>; renumbers", () => {
    const vtt = [
      "\ufeffWEBVTT - a film",
      "Kind: captions",
      "",
      "NOTE written by film_assembly",
      "",
      "STYLE",
      "::cue { color: red }",
      "",
      "intro",
      "00:01.250 --> 00:02.000 align:start line:0",
      "<v Narrator>Tom &amp; <i>Jerry</i> &lt;3</v>",
      "",
      "01:00:03.000 --> 01:00:04.000",
      "short <00:00:03.500>form",
      "",
    ].join("\r\n");
    expect(vttToSrt(enc(vtt))).toBe(
      "1\n00:00:01,250 --> 00:00:02,000\nTom & <i>Jerry</i> <3\n\n2\n01:00:03,000 --> 01:00:04,000\nshort form\n",
    );
  });

  it("refuses a file that is not WebVTT, as a whole", () => {
    expect(vttCues(enc("1\n00:00:00,000 --> 00:00:01,000\nan srt\n"))).toBeNull(); // no signature
    expect(vttCues(enc("WEBVTTX\n\n00:00:00.000 --> 00:00:01.000\nx\n"))).toBeNull();
    expect(vttCues(enc("WEBVTT\n\n00:00:01.000 --> 00:00:00.500\nbackwards\n"))).toBeNull();
    expect(vttCues(enc("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nok\n\njust words\nno timing\n"))).toBeNull();
    expect(vttCues(enc("WEBVTT\n\n"))).toBeNull(); // no cues
    expect(vttCues(new Uint8Array([0x57, 0x45, 0x42, 0x56, 0x54, 0x54, 0x0a, 0xff, 0xfe]))).toBeNull(); // not UTF-8
    expect(vttCues(enc("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\na\u0000b\n"))).toBeNull();
    expect(vttCues(new Uint8Array(2 * 1024 * 1024 + 1))).toBeNull();
  });

  it("a whitespace-only line inside a cue is cue text, not a cue boundary", () => {
    const srt = vttToSrt(enc("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhi\n \t\n00:00:05.000 --> 00:00:09.000\nX\n"));
    expect(srt).toBe("1\n00:00:00,000 --> 00:00:01,000\nhi\n00:00:05.000 - -> 00:00:09.000\nX\n");
  });

  it("a cue glued to the header is refused, not silently dropped", () => {
    expect(vttCues(enc("WEBVTT\n00:00:00.000 --> 00:00:01.000\nlost\n\n00:00:02.000 --> 00:00:03.000\nkept\n"))).toBeNull();
  });

  it("cues empty after their tags are dropped; a file of nothing but those is refused", () => {
    const one = vttCues(enc("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Bob></v>\n\n00:00:02.000 --> 00:00:03.000\nyes\n"));
    expect(one?.map((c) => c.text.trim())).toEqual(["yes"]);
    expect(vttCues(enc("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Bob></v>\n\n00:00:02.000 --> 00:00:03.000\n<c.x>\u200b</c>\n"))).toBeNull();
  });

  it("a forged timing line inside a cue's text cannot become a second cue", () => {
    const srt = vttToSrt(enc("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhi\n00:00:05.000 --> 00:00:09.000\n"));
    expect(srt).toBe("1\n00:00:00,000 --> 00:00:01,000\nhi\n00:00:05.000 - -> 00:00:09.000\n");
  });
});

describe("the pointer", () => {
  it("only a canonical uuid is a pointer", () => {
    expect(filmCaptionsPointer({ captions_asset_id: VTT })).toBe(VTT);
    expect(filmCaptionsPointer({ captions_asset_id: "../../etc/passwd" })).toBeNull();
    expect(filmCaptionsPointer([VTT])).toBeNull();
    expect(filmCaptionsPointer(null)).toBeNull();
  });

  it("a master without a film segment or a cut matches nothing", () => {
    const cap = { org_id: ORG, kind: "caption", mime: "text/vtt", provenance: prov({ role: "captions" }) };
    expect(isFilmCaptionsOf({ org_id: ORG, provenance: prov() }, cap)).toBe(true);
    expect(isFilmCaptionsOf({ org_id: ORG, provenance: prov({ film_segment_id: undefined }) }, cap)).toBe(false);
    expect(isFilmCaptionsOf({ org_id: ORG, provenance: prov({ cut_sha256: null }) }, cap)).toBe(false);
    expect(isFilmCaptionsOf({ org_id: null, provenance: prov() }, { ...cap, org_id: null })).toBe(false);
    expect(isFilmCaptionsOf({ org_id: ORG, provenance: prov() }, { ...cap, provenance: prov({ role: "film" }) })).toBe(false);
  });
});
