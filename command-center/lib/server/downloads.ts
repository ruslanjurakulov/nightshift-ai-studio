import "server-only";
import { existsSync } from "node:fs";
import { createClient } from "@/lib/supabase/server";
import { isCreditExempt } from "@/lib/credits";
import { readCreditAccount, readCreditPrices } from "@/lib/server/credits";
import {
  DOWNLOAD_REQUEST_COLUMNS,
  coerceDownloadRequests,
  coerceMaster,
  downloadPrices,
  type DownloadMaster,
  type DownloadRates,
  type DownloadRequestRow,
} from "@/lib/downloads";

/**
 * Where prepared downloads live on THIS host (deploy/docker-compose.yml mounts
 * the worker's downloads volume read-only at NIGHTSHIFT_DOWNLOADS_DIR). Null on
 * a host without it — Vercel has no shared volume — and then nothing is sold:
 * the route refuses before charging, and the panel offers 480p only.
 */
export function downloadsDir(): string | null {
  const dir = (process.env.NIGHTSHIFT_DOWNLOADS_DIR ?? "").trim();
  if (!dir.startsWith("/")) return null;
  try {
    return existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}

export interface DownloadPanelData {
  /** 0030 applied and readable. */
  available: boolean;
  /** A transient read failure, as opposed to an older schema without HD downloads. */
  readFailed?: boolean;
  /** This host can serve HD files (the shared volume is mounted). */
  host: boolean;
  master: DownloadMaster | null;
  prices: DownloadRates;
  requests: DownloadRequestRow[];
  /** Credits available to the video's organization (null = unknown). */
  balance: number | null;
  exempt: boolean;
}

/** 42P01 / PGRST205: no table; 42703 / PGRST204: no column. */
const MISSING_SCHEMA = new Set(["42P01", "PGRST205", "42703", "PGRST204"]);

/**
 * What the Download menu starts from, read as the signed-in user (RLS): the
 * worker-probed master of this video, the download prices, the organization's
 * available credits, and this video's download requests, newest first.
 */
export async function loadDownloads(videoId: string, channelId: string): Promise<DownloadPanelData> {
  const empty: DownloadPanelData = {
    available: false,
    host: downloadsDir() !== null,
    master: null,
    prices: {},
    requests: [],
    balance: null,
    exempt: false,
  };
  const supabase = await createClient();
  // No client is a deployment without a database: permanent, so "not available here", never a Retry that cannot succeed.
  if (!supabase) return empty;
  try {
    const [masterRes, reqRes, chRes, prices] = await Promise.all([
      supabase.from("download_masters").select("width,height,duration_seconds,bytes").eq("video_id", videoId).maybeSingle(),
      supabase
        .from("download_requests")
        .select(DOWNLOAD_REQUEST_COLUMNS)
        .eq("video_id", videoId)
        .order("created_at", { ascending: false })
        .limit(20),
      supabase.from("channels").select("org_id").eq("channel_id", channelId).maybeSingle(),
      readCreditPrices(supabase),
    ]);
    const errors = [masterRes.error, reqRes.error].filter((error) => error !== null);
    if (errors.length) {
      // A missing table or column (an older schema) is the same permanent state as no client.
      const missingSchema = errors.some((error) => MISSING_SCHEMA.has(error.code ?? ""));
      return missingSchema ? empty : { ...empty, readFailed: true };
    }
    const orgId = (chRes.data as { org_id?: string | null } | null)?.org_id ?? null;
    const exempt = isCreditExempt(orgId);
    let balance: number | null = null;
    if (orgId && !exempt) {
      const acc = await readCreditAccount(supabase, orgId);
      // A failed read is an unknown balance (null), never 0.
      balance = acc.failed ? null : acc.account ? acc.account.available : acc.supported ? 0 : null;
    }
    return {
      ...empty,
      available: true,
      master: coerceMaster(masterRes.data),
      prices: downloadPrices(prices.prices),
      requests: coerceDownloadRequests(reqRes.data),
      balance,
      exempt,
    };
  } catch {
    return { ...empty, readFailed: true };
  }
}
