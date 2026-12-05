import { IDEM_RE, parseFilmId } from "@/lib/films";

export const FILM_QUOTE_ID = /^fq-[0-9]{1,9}-[0-9a-f]{32}$/;
const WORD = /^[a-z][a-z0-9_]{0,63}$/;

export function recoveryWord(value: unknown): string | null {
  return typeof value === "string" && WORD.test(value) ? value : null;
}

export function recoveryMode(value: unknown) {
  return value === "resume" || value === "assembly" ? value : null;
}

export type RecoveryMode = NonNullable<ReturnType<typeof recoveryMode>>;

export interface RecoveryQuote {
  mode: RecoveryMode;
  from: string;
  quoteId: string | null;
  total: number | null;
  carried: number;
  exempt: boolean;
  startable: boolean;
  blockedBy: string[];
}

export function coerceRecoveryQuote(value: unknown): RecoveryQuote | null {
  if (!value || typeof value !== "object") return null;
  const q = value as Record<string, unknown>;
  const mode = recoveryMode(q.mode);
  const from = parseFilmId(q.from);
  if (!mode || !from || typeof q.carried !== "number" || !Number.isSafeInteger(q.carried) || q.carried < 0
      || typeof q.exempt !== "boolean" || typeof q.startable !== "boolean" || !Array.isArray(q.blockedBy)) return null;
  const total = typeof q.total === "number" && Number.isFinite(q.total) && q.total >= 0 ? q.total : null;
  const quoteId = typeof q.quoteId === "string" && FILM_QUOTE_ID.test(q.quoteId) ? q.quoteId : null;
  if ((total === null) !== (quoteId === null)) return null;
  const blockedBy = q.blockedBy.map((word: unknown) => recoveryWord(word) ?? "failed");
  if (q.startable && (total === null || blockedBy.length)) return null;
  return { mode, from, quoteId, total, carried: q.carried, exempt: q.exempt, startable: q.startable, blockedBy };
}

export interface RecoveryReceipt {
  quote_id: string;
  idem: string;
  mode: RecoveryMode;
}

export function coerceRecoveryReceipt(value: unknown): RecoveryReceipt | null {
  if (!value || typeof value !== "object") return null;
  const { quote_id, idem, mode: rawMode } = value as Record<string, unknown>;
  const mode = recoveryMode(rawMode);
  return mode && typeof quote_id === "string" && FILM_QUOTE_ID.test(quote_id) && typeof idem === "string" && IDEM_RE.test(idem)
    ? { quote_id, idem, mode } : null;
}
