import { describe, expect, it } from "vitest";
import { BRIEF_MAX_BYTES, NUMBER_WORST, briefBytes } from "@/lib/brain/brief-size";

/**
 * Probe on briefBytes (0276), beyond brief-size.test.ts. What would break without these: the turn route's `>` off by one at
 * 262144, so a BRIEF the database stores is refused (or one it refuses is sent as "ok"); a top-level-only exclusion of the sheets
 * that reaches into nested keys (the database's `-` does not); and any value counted shorter than the JSON PostgREST sends.
 */

const enc = new TextEncoder();
/** jsonb's text form for JSON values without non-integer numbers: ", " between items, ": " after a key. */
function jsonbText(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(jsonbText).join(", ")}]`;
  const e = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
  return `{${e.map(([k, x]) => `${JSON.stringify(k)}: ${jsonbText(x)}`).join(", ")}}`;
}
const bytesOf = (v: unknown) => enc.encode(jsonbText(v)).length;

describe("the 262144-byte boundary the route compares with >", () => {
  // {"t": "<n chars>"} is n + 9 bytes.
  it("ASCII: exactly the limit is not over, one byte more is", () => {
    const at = { t: "x".repeat(BRIEF_MAX_BYTES - 9) };
    expect(briefBytes(at)).toBe(BRIEF_MAX_BYTES);
    expect(briefBytes({ t: "x".repeat(BRIEF_MAX_BYTES - 8) })).toBe(BRIEF_MAX_BYTES + 1);
  });

  it("Uzbek ʻ (U+02BB) and ʼ (U+02BC) count two bytes each, so half as many letters reach the limit", () => {
    const n = (BRIEF_MAX_BYTES - 9) / 2 - 0.5; // 131067 two-byte letters + 1 ASCII = 262135 bytes of text
    const at = { t: "ʻ".repeat(Math.floor(n / 2)) + "ʼ".repeat(Math.ceil(n / 2)) + "x" };
    expect(briefBytes(at)).toBe(BRIEF_MAX_BYTES);
    expect(briefBytes({ t: at.t + "x" })).toBe(BRIEF_MAX_BYTES + 1);
  });

  it("an escaped newline is two bytes, a control character six: an all-newline story is over at half the length", () => {
    expect(briefBytes({ t: "\n".repeat(10) })).toBe(9 + 20);
    expect(briefBytes({ t: "\u0001".repeat(10) })).toBe(9 + 60);
  });
});

describe("what is left out, and what is not", () => {
  it("only the top-level ref_sheets and film_link: the same keys nested inside are counted, as jsonb's `-` does", () => {
    const nested = { scenes: [{ ref_sheets: [1], film_link: "x" }] };
    expect(briefBytes(nested)).toBe(bytesOf(nested));
    expect(briefBytes({ ...nested, ref_sheets: [{ big: "y".repeat(1000) }], film_link: { film_id: "z" } })).toBe(bytesOf(nested));
  });

  it("a non-object BRIEF is measured whole (null, an array holding ref_sheets, a string)", () => {
    expect(briefBytes(null)).toBe(4);
    expect(briefBytes([{ ref_sheets: 1 }])).toBe(bytesOf([{ ref_sheets: 1 }]));
    expect(briefBytes("Oʻzbek")).toBe(enc.encode('"Oʻzbek"').length);
  });

  it("does not change the BRIEF it measures (the route writes the same object afterwards, sheets carried)", () => {
    const b = { title: "T", ref_sheets: [{ character_id: "c1" }], film_link: { film_id: "f" } };
    const copy = structuredClone(b);
    briefBytes(b);
    expect(b).toEqual(copy);
  });
});

describe("never shorter than what PostgREST sends", () => {
  it("-0, NaN, Infinity and undefined in an array count as JSON writes them", () => {
    expect(briefBytes({ n: -0 })).toBe(bytesOf({ n: 0 }));
    expect(briefBytes({ a: NaN, b: Infinity, c: -Infinity })).toBe(bytesOf({ a: null, b: null, c: null }));
    expect(briefBytes({ l: [undefined, 1] })).toBe(bytesOf({ l: [null, 1] }));
  });

  it("Unicode keys, emoji, RTL and zero-width text are counted in UTF-8 bytes, keys included", () => {
    const b = { "ʻqahramonʼ": "👩🏽‍🚀", "عنوان": "שלום​", "物語": ["Жизнь", " "] };
    expect(briefBytes(b)).toBe(bytesOf(b));
  });

  it("a deeply nested and a very long-listed BRIEF match jsonb's text exactly", () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 200; i++) deep = { [`k${i}`]: [deep, i, true, null] };
    expect(briefBytes(deep)).toBe(bytesOf(deep));
    const wide = { scenes: Array.from({ length: 5000 }, (_, i) => ({ id: `s${i}`, t: "maʼlumot", n: i - 2500 })) };
    expect(briefBytes(wide)).toBe(bytesOf(wide));
  });

  it("a non-integer number is never counted below its own JSON length", () => {
    for (const n of [Number.MIN_VALUE, -Number.MAX_VALUE, 123.456789012345, 1 / 3]) {
      expect(briefBytes({ n })).toBe(7 + NUMBER_WORST);
      expect(NUMBER_WORST).toBeGreaterThanOrEqual(JSON.stringify(n).length);
    }
  });

  // Lens N8: JSON.stringify (and so PostgREST) writes a toJSON object as what toJSON returns; briefBytes counts it as {}.
  it("N8: a Date is counted as the ISO string JSON writes, not as {}", () => {
    const at = new Date(0);
    expect(briefBytes({ at })).toBe(enc.encode(`{"at": ${JSON.stringify(at)}}`).length);
  });

  it("N8: any object with toJSON is counted as what it serialises to", () => {
    const v = { toJSON: () => "x".repeat(1000) };
    expect(briefBytes({ v })).toBeGreaterThanOrEqual(1000);
  });
});
