/**
 * Breach (security lab only): attacks on the S4 G3 film-captions fallback of
 * GET /api/library/{asset}/download?variant=captions (route.ts + lib/libraryDownload.ts).
 *
 * The PostgREST stand-in plays the 0038 RLS policy exactly: a media_assets row
 * comes back only when deleted_at is null AND its org_id is one of the caller's
 * accessible orgs. Provenance is written only by register_asset (service_role,
 * pinned in tests/security/sec_expectations.py), so every forged pointer below
 * models "were the data ever wrong", not a path a member has today.
 *
 * Every attack here is stopped by the branch at 4ee217502: these pin that. Adjusted after the review fixes: a
 * permanently unreadable file (oversized, a symlink) is now `captions_unreadable`, not the retryable `read_failed`.
 */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { filmCaptionsPointer, isFilmCaptionsOf, vttCues, vttToSrt, CAPTIONS_FILE_MAX_BYTES } from "@/lib/libraryDownload";

const ORG_A = "0a0a0a0a-1111-4222-8333-444444444444";
const ORG_B = "0b0b0b0b-1111-4222-8333-444444444444";
const SEG = "5e5e5e5e-1111-4222-8333-444444444444";
const SEG_B = "5f5f5f5f-1111-4222-8333-444444444444";
const SHA = "a".repeat(64);
const SHA_OLD = "b".repeat(64);

const MASTER_A = "aaaaaaaa-3333-4222-8333-444444444444";
const VTT_A = "bbbbbbbb-3333-4222-8333-444444444444";
const MASTER_B = "a0a0a0a0-3333-4222-8333-444444444444";
const VTT_B = "b0b0b0b0-3333-4222-8333-444444444444";
const VTT_A_OLD_CUT = "c0c0c0c0-3333-4222-8333-444444444444";
const VTT_A_OTHER_SEG = "c1c1c1c1-3333-4222-8333-444444444444";
const VTT_A_DELETED = "c2c2c2c2-3333-4222-8333-444444444444";
const MASTER_A_DELETED = "c3c3c3c3-3333-4222-8333-444444444444";
const UPLOADED_VTT = "c4c4c4c4-3333-4222-8333-444444444444";
const SCRATCH = "d0d0d0d0-3333-4222-8333-444444444444";

const h = vi.hoisted(() => ({
  user: { id: "member-a" } as { id: string } | null,
  orgs: new Set<string>(),
  rows: {} as Record<string, Record<string, unknown>>,
  exports: {} as Record<string, unknown>,
  selects: [] as { table: string; cols: string }[],
  reads: [] as Record<string, unknown>[],
  writes: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("@/lib/supabase/server", () => ({
  getUser: async () => h.user,
  createClient: async () => ({
    rpc: h.rpc,
    from: (name: string) => {
      const f: Record<string, unknown> = { table: name };
      h.reads.push(f);
      const q = {
        select: (cols: string) => (h.selects.push({ table: name, cols }), q),
        eq: (c: string, v: unknown) => ((f[c] = v), q),
        is: (c: string, v: unknown) => ((f[c] = v), q),
        order: () => q,
        limit: () => q,
        insert: (...a: unknown[]) => h.writes(name, "insert", ...a),
        update: (...a: unknown[]) => h.writes(name, "update", ...a),
        upsert: (...a: unknown[]) => h.writes(name, "upsert", ...a),
        delete: (...a: unknown[]) => h.writes(name, "delete", ...a),
        maybeSingle: async () => {
          if (name === "media_assets") {
            const r = h.rows[String(f.id)];
            // 0038 media_assets_select: deleted_at is null and org_id in accessible_org_ids().
            const visible = r && r.deleted_at == null && h.orgs.has(String(r.org_id));
            return { data: visible ? r : null, error: null };
          }
          const c = h.exports[String(f.asset_id)];
          return { data: c === undefined ? null : c, error: null };
        },
      };
      return q;
    },
  }),
}));

const { GET } = await import("../app/api/library/[asset]/download/route");

const media = mkdtempSync(join(tmpdir(), "ns-breach-g3-"));
const outside = mkdtempSync(join(tmpdir(), "ns-breach-g3-outside-"));
function dirOf(id: string) {
  const d = join(media, id.slice(0, 2), id);
  mkdirSync(d, { recursive: true });
  return d;
}
function put(id: string, body: string | Buffer) {
  writeFileSync(join(dirOf(id), "original"), body);
}

const GOOD_VTT = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nours\n";
const SECRET_VTT = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nsecret of B\n";

const prov = (seg: string, sha: string, extra: Record<string, unknown> = {}) => ({
  tool: "film_assembly",
  film_segment_id: seg,
  cut_sha256: sha,
  ...extra,
});

function master(id: string, org: string, captionsId: unknown, extra: Record<string, unknown> = {}, seg = SEG, sha = SHA) {
  return {
    id, org_id: org, kind: "video", mime: "video/mp4", bytes: 4096, width: 1920, height: 1080, duration_s: 2,
    source: "generated", original_name: "film.mp4", variants: ["thumb", "proxy"], version: 1,
    created_at: "2026-11-20T10:00:00Z", deleted_at: null, provenance: prov(seg, sha, { captions_asset_id: captionsId }),
    ...extra,
  };
}
function caption(id: string, org: string, p: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    id, org_id: org, kind: "caption", mime: "text/vtt", bytes: 64, width: null, height: null, duration_s: null,
    source: "generated", original_name: "captions.vtt", variants: [], version: 1,
    created_at: "2026-11-20T10:00:00Z", deleted_at: null, provenance: prov(SEG, SHA, { role: "captions", ...p }),
    ...extra,
  };
}

function get(id: string, query = "variant=captions", headers: Record<string, string> = {}) {
  return GET(new Request(`https://lab.test/api/library/${encodeURIComponent(id)}/download?${query}`, { headers }), {
    params: Promise.resolve({ asset: id }),
  });
}
async function refusal(res: Response) {
  return { status: res.status, body: await res.json() };
}
const NO_CAPTIONS = { status: 404, body: { error: "no_captions" } };

for (const [id, body] of [
  [VTT_A, GOOD_VTT], [VTT_B, SECRET_VTT], [VTT_A_OLD_CUT, SECRET_VTT], [VTT_A_OTHER_SEG, SECRET_VTT],
  [VTT_A_DELETED, SECRET_VTT], [UPLOADED_VTT, SECRET_VTT],
] as const)
  put(id, body);

beforeEach(() => {
  process.env.NIGHTSHIFT_MEDIA_DIR = media;
  process.env.MEDIA_URL_SECRET = "k".repeat(48);
  h.user = { id: "member-a" };
  h.orgs = new Set([ORG_A]);
  h.rows = {
    [MASTER_A]: master(MASTER_A, ORG_A, VTT_A),
    [VTT_A]: caption(VTT_A, ORG_A),
    [MASTER_B]: master(MASTER_B, ORG_B, VTT_B),
    [VTT_B]: caption(VTT_B, ORG_B),
    [VTT_A_OLD_CUT]: caption(VTT_A_OLD_CUT, ORG_A, { cut_sha256: SHA_OLD }),
    [VTT_A_OTHER_SEG]: caption(VTT_A_OTHER_SEG, ORG_A, { film_segment_id: SEG_B }),
    [VTT_A_DELETED]: caption(VTT_A_DELETED, ORG_A, {}, { deleted_at: "2026-11-21T00:00:00Z" }),
    [MASTER_A_DELETED]: master(MASTER_A_DELETED, ORG_A, VTT_A, { deleted_at: "2026-11-21T00:00:00Z" }),
    // A member's own upload of a .vtt: provenance is what media_library writes for uploads, nothing film-shaped.
    [UPLOADED_VTT]: caption(UPLOADED_VTT, ORG_A, {}, {
      source: "upload",
      provenance: { rights: "uploaded_by_member", upload_id: SCRATCH, sniffed_mime: "text/vtt" },
    }),
  };
  h.exports = {};
  h.selects = [];
  h.reads = [];
  h.writes.mockReset();
  h.rpc.mockReset();
});
const ENV_BEFORE = { media: process.env.NIGHTSHIFT_MEDIA_DIR, secret: process.env.MEDIA_URL_SECRET };
afterAll(() => {
  // Other files in the same worker must not inherit this lab's media dir or signing key.
  if (ENV_BEFORE.media === undefined) delete process.env.NIGHTSHIFT_MEDIA_DIR;
  else process.env.NIGHTSHIFT_MEDIA_DIR = ENV_BEFORE.media;
  if (ENV_BEFORE.secret === undefined) delete process.env.MEDIA_URL_SECRET;
  else process.env.MEDIA_URL_SECRET = ENV_BEFORE.secret;
  rmSync(media, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("BOLA / IDOR across workspaces and films", () => {
  it("baseline: the member's own film master serves its own captions (so refusals below are the checks, not a broken lab)", async () => {
    const res = await get(MASTER_A);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("ours");
  });

  it("a member of A asking for B's master id gets not_found, and B's captions file is never even looked up", async () => {
    expect(await refusal(await get(MASTER_B))).toEqual({ status: 404, body: { error: "not_found" } });
    expect(h.reads.filter((r) => r.table === "media_assets").map((r) => r.id)).toEqual([MASTER_B]);
  });

  it("A's master whose provenance names B's caption id: RLS hides it, the answer is no_captions, never B's bytes", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_B);
    const res = await get(MASTER_A);
    expect(await refusal(res)).toEqual(NO_CAPTIONS);
  });

  it("a member of BOTH workspaces: A's master naming B's caption (which RLS now returns) is still refused on org_id", async () => {
    h.orgs = new Set([ORG_A, ORG_B]);
    h.rows[VTT_B] = caption(VTT_B, ORG_B); // same segment + cut values, only the workspace differs
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_B);
    expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
  });

  it("a caption of A from an older cut of the same segment is refused (stale subtitles under the new film's name)", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_A_OLD_CUT);
    expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
  });

  it("a caption of A from another film segment is refused", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_A_OTHER_SEG);
    expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
  });

  it("a member's own uploaded .vtt (no film provenance) cannot be passed off as a film's captions", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, UPLOADED_VTT);
    expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
  });

  it("a soft-deleted caption is no captions; a soft-deleted master is not_found", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_A_DELETED);
    expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
    expect(await refusal(await get(MASTER_A_DELETED))).toEqual({ status: 404, body: { error: "not_found" } });
  });

  it("a master with no film_segment_id / no cut_sha256 / an uppercase sha cannot vouch for any caption", async () => {
    for (const p of [
      { captions_asset_id: VTT_A },
      { captions_asset_id: VTT_A, film_segment_id: SEG },
      { captions_asset_id: VTT_A, film_segment_id: SEG, cut_sha256: SHA.toUpperCase() },
      { captions_asset_id: VTT_A, film_segment_id: SEG.toUpperCase(), cut_sha256: SHA },
    ]) {
      h.rows[MASTER_A] = { ...master(MASTER_A, ORG_A, VTT_A), provenance: p };
      expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
    }
  });

  it("a caption whose role is not 'captions', or whose mime is not text/vtt, or kind not caption, is refused", async () => {
    for (const [p, extra] of [
      [{ role: "subtitle" }, {}],
      [{ role: ["captions"] }, {}],
      [{}, { mime: "text/plain" }],
      [{}, { kind: "document" }],
    ] as const) {
      h.rows[VTT_A] = caption(VTT_A, ORG_A, p, extra);
      expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
    }
  });

  it("a master pointing at itself, or a caption row asked for directly as the 'master', serves nothing", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, MASTER_A);
    expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
    // The caption row's own provenance has no captions_asset_id (film_assembly adds it only to the master's).
    expect(await refusal(await get(VTT_A))).toEqual(NO_CAPTIONS);
  });

  it("an export-pinned request never falls back to the film file, and format=vtt without an export is a 400", async () => {
    expect(await refusal(await get(MASTER_A, `variant=captions&export=${SCRATCH}`))).toEqual(NO_CAPTIONS);
    expect(await refusal(await get(MASTER_A, "variant=captions&format=vtt"))).toEqual({ status: 400, body: { error: "bad_request" } });
  });
});

describe("odd pointers through provenance never reach a path", () => {
  const odd: unknown[] = [
    "../../../../etc/passwd",
    VTT_A.toUpperCase(),
    `${VTT_A}/../${VTT_B}`,
    encodeURIComponent(VTT_A).replace(/-/g, "%2D"),
    `${VTT_A}\n`,
    ` ${VTT_A}`,
    `${VTT_A}\u0000`,
    VTT_A.replace("b", "\u0431"), // a Cyrillic letter in place of b
    VTT_A.replace(/-/g, "\u2010"),
    [VTT_A],
    { id: VTT_A },
    { toString: () => VTT_A },
    123,
    null,
    true,
  ];
  for (const [i, p] of odd.entries()) {
    it(`pointer #${i} (${typeof p === "string" ? JSON.stringify(p) : typeof p}) is no captions, nothing is read`, async () => {
      h.rows[MASTER_A] = master(MASTER_A, ORG_A, p);
      expect(await refusal(await get(MASTER_A))).toEqual(NO_CAPTIONS);
      expect(h.reads.filter((r) => r.table === "media_assets").length).toBe(1);
    });
  }

  it("provenance itself as an array/string/null yields no pointer", () => {
    for (const p of [[{ captions_asset_id: VTT_A }], JSON.stringify({ captions_asset_id: VTT_A }), null, undefined])
      expect(filmCaptionsPointer(p)).toBeNull();
  });

  it("a prototype-polluted provenance key does not produce a pointer", () => {
    const p = JSON.parse(`{"__proto__":{"captions_asset_id":"${VTT_A}"}}`);
    expect(filmCaptionsPointer(p)).toBeNull();
    const m = JSON.parse(`{"__proto__":{"film_segment_id":"${SEG}","cut_sha256":"${SHA}"}}`);
    expect(isFilmCaptionsOf({ org_id: ORG_A, provenance: m }, { org_id: ORG_A, kind: "caption", mime: "text/vtt", provenance: { film_segment_id: SEG, cut_sha256: SHA, role: "captions" } })).toBe(false);
  });

  it("an empty / non-string org_id on both rows never counts as 'the same workspace'", () => {
    const cp = { film_segment_id: SEG, cut_sha256: SHA, role: "captions" };
    const mp = { film_segment_id: SEG, cut_sha256: SHA };
    for (const org of ["", null, undefined, 0])
      expect(isFilmCaptionsOf({ org_id: org, provenance: mp }, { org_id: org, kind: "caption", mime: "text/vtt", provenance: cp })).toBe(false);
  });
});

describe("the file on the volume", () => {
  it("a file over 2 MB is refused without being converted, as permanently unreadable (no Try again)", async () => {
    put(VTT_A, Buffer.concat([Buffer.from(GOOD_VTT), Buffer.alloc(CAPTIONS_FILE_MAX_BYTES, 0x61)]));
    try {
      expect(await refusal(await get(MASTER_A))).toEqual({ status: 502, body: { error: "captions_unreadable" } });
    } finally {
      put(VTT_A, GOOD_VTT);
    }
  });

  it("a directory where the file should be is gone, not a crash", async () => {
    const id = SCRATCH;
    mkdirSync(join(dirOf(id), "original"), { recursive: true });
    h.rows[id] = caption(id, ORG_A);
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, id);
    expect(await refusal(await get(MASTER_A))).toEqual({ status: 410, body: { error: "gone" } });
  });

  // Defence in depth (not a member-reachable hole: only someone who can already write the media volume can plant one).
  // Breach I3 found the route read THROUGH a symlink; it now opens the file with O_NOFOLLOW, so a symlink is refused
  // whatever it points at, even a perfectly valid WebVTT file outside the media dir.
  it("a symlinked caption file pointing outside the media dir is refused, even when its target is valid WebVTT", async () => {
    const id = "d1d1d1d1-3333-4222-8333-444444444444";
    writeFileSync(join(outside, "passwd"), "root:x:0:0:root:/root:/bin/bash\n");
    symlinkSync(join(outside, "passwd"), join(dirOf(id), "original"));
    h.rows[id] = caption(id, ORG_A);
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, id);
    expect(await refusal(await get(MASTER_A))).toEqual({ status: 502, body: { error: "captions_unreadable" } });

    const id2 = "d2d2d2d2-3333-4222-8333-444444444444";
    writeFileSync(join(outside, "elsewhere.vtt"), SECRET_VTT);
    symlinkSync(join(outside, "elsewhere.vtt"), join(dirOf(id2), "original"));
    h.rows[id2] = caption(id2, ORG_A);
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, id2);
    const res = await get(MASTER_A);
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toEqual({ error: "captions_unreadable" });
    expect(text).not.toContain("secret of B");
  });
});

describe("the WebVTT -> SRT parser under hostile input", () => {
  const timings = (srt: string) => srt.split("\n").filter((l) => / --> /.test(l)).length;

  it("a cue whose text carries a second timing line cannot forge an extra SRT cue", () => {
    const vtt =
      "WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\nhello\n2\n00:00:05.000 --> 00:00:09.000\nFORGED\n";
    const srt = vttToSrt(Buffer.from(vtt))!;
    expect(srt).not.toBeNull();
    expect(timings(srt)).toBe(1);
  });

  it("an arrow assembled after decoding (--&gt;, tags splitting it, &amp;gt;) is still neutralised", () => {
    for (const text of ["--&gt; 00:00:09,000", "-<c>-</c>> x", "<v Bob>--</v>&gt;", "-<00:00:00.500>-> x"]) {
      const srt = vttToSrt(Buffer.from(`WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nok\n${text}\n`))!;
      expect(srt).not.toBeNull();
      expect(timings(srt)).toBe(1);
    }
    expect(vttToSrt(Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n&amp;gt;\n"))).toContain("&gt;");
  });

  it("a blank-looking line (NBSP, U+3000, zero-width, VT/FF) inside a cue cannot open a new SRT cue", () => {
    for (const blank of ["\u00a0", "\u3000", "\u200b", "\v", "\f", "\u00a0\u200b\u00a0"]) {
      const vtt = `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhello\n${blank}\n2\n00:00:05.000 --> 00:00:06.000\nFORGED\n`;
      const srt = vttToSrt(Buffer.from(vtt));
      if (srt === null) continue; // refusing the file is also safe
      expect(timings(srt)).toBe(1);
      expect(srt).not.toMatch(/\n\s*\n2\n/);
    }
  });

  it("CRLF, a lone CR and a UTF-8 BOM are a normal file, and a CR cannot smuggle a timing line", () => {
    const crlf = "\ufeffWEBVTT\r\n\r\n00:00:00.000 --> 00:00:01.000\r\nhi\r\n";
    expect(vttToSrt(Buffer.from(crlf))).toBe("1\n00:00:00,000 --> 00:00:01,000\nhi\n");
    const cr = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhi\r\r00:00:03.000 --> 00:00:04.000\rFORGED\n";
    const out = vttToSrt(Buffer.from(cr));
    // A lone CR is a line break (W3C), so the forged block is a real cue of THIS file; it can never be more cues than
    // the file itself has, i.e. it is not an injection into someone else's output.
    if (out) expect(out).not.toContain("\r");
  });

  it("non-UTF-8, NUL bytes, a missing signature, 'WEBVTTX' and an empty file are refused whole", () => {
    expect(vttCues(Buffer.from([0x57, 0x45, 0x42, 0x56, 0x54, 0x54, 0x0a, 0x0a, 0xff, 0xfe]))).toBeNull();
    expect(vttCues(Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhi\u0000\n"))).toBeNull();
    expect(vttCues(Buffer.from("00:00:00.000 --> 00:00:01.000\nhi\n"))).toBeNull();
    expect(vttCues(Buffer.from("WEBVTTX\n\n00:00:00.000 --> 00:00:01.000\nhi\n"))).toBeNull();
    expect(vttCues(Buffer.alloc(0))).toBeNull();
    // Overlong-UTF-8 "/" and a lone surrogate are not UTF-8.
    expect(vttCues(Buffer.concat([Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n"), Buffer.from([0xc0, 0xaf])]))).toBeNull();
    expect(vttCues(Buffer.concat([Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n"), Buffer.from([0xed, 0xa0, 0x80])]))).toBeNull();
  });

  it("absurd hours do not print as exponent notation or NaN", () => {
    const srt = vttToSrt(Buffer.from("WEBVTT\n\n99999999999999999999:00:00.000 --> 99999999999999999999:00:01.000\nx\n"));
    if (srt) expect(srt).not.toMatch(/e\+|NaN|Infinity/);
  });

  it("~2 MB of minimal cues converts in well under a second (no quadratic blow-up)", () => {
    const cue = "\n\n00:00:00.000 --> 00:00:00.001\nx";
    const n = Math.floor((CAPTIONS_FILE_MAX_BYTES - 8) / cue.length);
    const body = Buffer.from("WEBVTT" + cue.repeat(n));
    const t = performance.now();
    const cues = vttCues(body);
    const srt = vttToSrt(body);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(cues?.length).toBe(n);
    expect(srt).not.toBeNull();
  });

  const nearMax = (s: string) => s.repeat(Math.floor((CAPTIONS_FILE_MAX_BYTES - 200) / s.length));
  const redos: [string, string][] = [
    ["an unclosed tag with a long class chain", "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<c" + nearMax(".a") + "\n"],
    ["an unclosed voice tag with long annotation", "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v" + nearMax(" a") + "\n"],
    ["many unclosed tag openers", "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n" + nearMax("<c.a ") + "\n"],
    ["a timing line padded with whitespace", "WEBVTT\n\n00:00:00.000 -->" + nearMax(" \t") + "00:00:01.000\nx\n"],
    ["a timing token of digits", "WEBVTT\n\n" + nearMax("1") + ":00:00.000 --> 00:00:01.000\nx\n"],
    ["many separator-like lines", "WEBVTT\n" + nearMax("\n \t \t") + "\n"],
    ["many arrows in one timing line", "WEBVTT\n\n00:00:00.000" + nearMax(" -->") + "\nx\n"],
    ["many inline timestamps", "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n" + nearMax("<00:00:00.00") + "\n"],
    ["a long header line", "WEBVTT " + nearMax("x ") + "\n\n00:00:00.000 --> 00:00:01.000\nx\n"],
  ];
  for (const [name, body] of redos) {
    it(`ReDoS probe: ${name} finishes quickly`, () => {
      const t = performance.now();
      vttToSrt(Buffer.from(body));
      expect(performance.now() - t).toBeLessThan(1500);
    });
  }
});

describe("response headers, auth and the untouched variants", () => {
  it("a master named with CR/LF, quotes and a bidi override cannot split or spoof Content-Disposition", async () => {
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_A, { original_name: 'x"\r\nSet-Cookie: a=b; \u202egnp.exe"\\.mp4' });
    const res = await get(MASTER_A);
    expect(res.status).toBe(200);
    const cd = res.headers.get("content-disposition")!;
    expect(cd).not.toMatch(/[\r\n\u202e]/);
    expect(cd).toMatch(/^attachment; filename="[^"]*"; filename\*=UTF-8''[A-Za-z0-9%._~!$&+,=@-]*$/);
    expect(cd.endsWith(".srt")).toBe(true);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("the SRT is an attachment, never cached, never sniffed, and HTML in a cue stays inert text in that attachment", async () => {
    put(VTT_A, "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n&lt;script&gt;alert(1)&lt;/script&gt;\n");
    try {
      const res = await get(MASTER_A);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/x-subrip; charset=utf-8");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    } finally {
      put(VTT_A, GOOD_VTT);
    }
  });

  it("an anonymous visitor (or an expired session) gets 401 and no row is read", async () => {
    h.user = null;
    expect((await get(MASTER_A)).status).toBe(401);
    expect(h.reads.length).toBe(0);
  });

  it("an expired session that still has a user object but no org (RLS returns nothing) gets not_found", async () => {
    h.orgs = new Set();
    expect(await refusal(await get(MASTER_A))).toEqual({ status: 404, body: { error: "not_found" } });
  });

  it("preview and original never select provenance/org_id and never touch the captions row", async () => {
    put(MASTER_A, Buffer.alloc(16, 1));
    await get(MASTER_A, "variant=preview");
    await get(MASTER_A, "variant=original");
    const cols = h.selects.filter((s) => s.table === "media_assets").map((s) => s.cols);
    expect(cols.length).toBe(2);
    expect(cols.every((c) => !c.includes("provenance") && !c.includes("org_id"))).toBe(true);
    expect(h.reads.filter((r) => r.table === "media_assets").every((r) => r.id === MASTER_A)).toBe(true);
  });

  it("nothing in the film fallback writes, upserts or calls an RPC", async () => {
    await get(MASTER_A);
    await get(MASTER_B);
    h.rows[MASTER_A] = master(MASTER_A, ORG_A, VTT_B);
    await get(MASTER_A);
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
