/**
 * "Run now": is a vendor this run is configured to spend on KNOWN to be empty or below its floor (migration 0285, ledger BR-L-235)?
 *
 * Why the route asks, and asks first. /api/agent/run holds the person's credits in one request (reserve_credits) and, on the queue,
 * inserts the run in a second one. 0285's render_jobs trigger refuses a run on a known-empty vendor, but by then the hold of the
 * first request is committed and stays open until it expires; on the Actions backend no row is written at all. So the route calls
 * run_vendor_balance_check AS THE SIGNED-IN USER before anything is held. The database answers `{"ok": true}` or the refusal
 * `provider_unavailable` (NS400); it never says which vendor, its state or an amount (BR-L-021), and only an admin of the channel
 * may ask (it answers `forbidden` to anyone else, which the route's own admin check already refused).
 *
 * Unknown is not a refusal (rule 5: an unread balance is never "empty"). So the only answer that stops the run is the refusal
 * itself. "The function does not exist" (0285 not applied) and a check that could not be answered let the run go on, exactly as
 * before 0285: the queue worker asks again before it spends anything (modules/vendor_balance_gate.py), and the second case is said
 * in the server log.
 */

type Rpc = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;

/** PostgREST's answer to a function that is not there (PGRST202, HTTP 404) and Postgres's own (42883). */
const FUNCTION_ABSENT = /^(PGRST202|42883)$/;

export type RunVendorRefusal = "provider_unavailable";

/** The run's footage choices as the database reads them (render_jobs params): only the two names it can check. */
export function runVendorParams(opts: { videoProvider?: string; imageProvider?: string }): Record<string, string> {
  const p: Record<string, string> = {};
  if (opts.videoProvider) p.video_provider = opts.videoProvider;
  if (opts.imageProvider) p.image_provider = opts.imageProvider;
  return p;
}

/** "provider_unavailable" when the database refuses the run; null when it may go on (or the gate could not be asked). */
export async function runVendorRefusal(
  client: { rpc: Rpc } | null,
  channelId: string,
  params: Record<string, string>,
): Promise<RunVendorRefusal | null> {
  if (!client) return null;
  try {
    const { error } = await client.rpc("run_vendor_balance_check", { p_channel: channelId, p_params: params });
    if (!error) return null;
    if (error.code === "NS400" && (error.message ?? "").trim() === "provider_unavailable") return "provider_unavailable";
    if (!FUNCTION_ABSENT.test(error.code ?? "")) {
      // Server side only, the closed code: never the vendor, the channel's settings or the user.
      console.warn(`[agent-run] vendor balance check unanswered (${error.code ?? "no code"}); the run goes on unverified`);
    }
    return null;
  } catch {
    console.warn("[agent-run] vendor balance check unanswered (no response); the run goes on unverified");
    return null;
  }
}
