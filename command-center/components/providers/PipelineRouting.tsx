"use client";

import { useMemo, useRef, useState } from "react";
import { operatorFailureText } from "@/lib/setup-errors";
import { postOperator } from "@/lib/operator-post";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useToast } from "@/components/feedback/ToastProvider";
import { useConfirm } from "@/components/feedback/ConfirmDialog";
import type { RoutingDefaults, RoutingOption, RoutingVariables } from "@/lib/provider-types";

/**
 * Pipeline routing — choose which generator the pipeline actually uses.
 *
 * Entering a provider key (above) does not by itself switch the pipeline: the
 * bot reads which video/image generator to use from GitHub Actions *variables*
 * (config.py → CHRONOS_VIDEO_PROVIDER / CHRONOS_IMAGE_PROVIDER and their enable
 * flags), which the daily workflow forwards into the run. This panel writes
 * those variables through /api/setup/variables, so picking "Higgsfield" here is
 * what makes the next run render with Higgsfield.
 *
 * The enable wiring is provider-specific and mirrors config.py exactly:
 *   • a generic video provider needs CHRONOS_VIDEO_PROVIDER=<id> AND
 *     CHRONOS_ENABLE_VIDEO_GEN=1 (plus its key);
 *   • MiniMax is gated by its own CHRONOS_ENABLE_MINIMAX_BROLL flag instead;
 *   • "Stock only" turns both video flags off, so the pipeline uses Pexels;
 *   • image generation needs CHRONOS_IMAGE_PROVIDER=<id> AND
 *     CHRONOS_ENABLE_IMAGE_GEN=1.
 * Selecting an option writes the whole consistent set at once, so the flags can
 * never disagree with the chosen provider.
 *
 * The screen follows the saved state, not the tap: a choice is shown as chosen
 * only after the write landed, so a failed save leaves the old generator on
 * screen (it is the one the pipeline will still use). Switching a generator and
 * turning autopilot on ask first; turning it off does not.
 */

const TRUTHY = new Set(["1", "true", "yes", "on"]);
const truthy = (v: string | undefined) => !!v && TRUTHY.has(v.trim().toLowerCase());

type Vars = Record<string, string>;
type SaveState = "idle" | "saving" | "saved" | "error";

export function PipelineRouting({
  initial,
  configured,
  githubConfigured,
  routingSetupHint = null,
  defaults,
  vars,
  videoProviders,
  imageGenerators,
}: {
  /** The video generators (lib/providers.ts, server-only), from the page: the vendor list is not in a static chunk. */
  videoProviders: RoutingOption[];
  /** The image generators (lib/imageProviders.ts, server-only). Pexels is the stock fallback ("off"), not one of them;
   *  two of them reuse an LLM key (OpenAI, Gemini), which is why they are their own list. */
  imageGenerators: RoutingOption[];
  /** Current values of the routing variables, name→value (absent = default). */
  initial: Vars;
  /** Secret names GitHub reports as set — used to warn when a key is missing. */
  configured: string[];
  githubConfigured: boolean;
  /** The operator's sentence naming the forwarding variables (lib/server/config-hints.ts), or null for the dictionary's. */
  routingSetupHint?: string | null;
  /** The pipeline's defaults (config.py), from the server: a vendor id here would ship in this page's static chunk. */
  defaults: RoutingDefaults;
  /** The routing variables' names, from the server (lib/server/pipeline-options.ts): one of them names the b-roll vendor. */
  vars: RoutingVariables;
}) {
  const { t } = useI18n();
  const configuredSet = useMemo(() => new Set(configured), [configured]);
  const secretFor = (id: string) => videoProviders.find((p) => p.id === id)?.secretName;
  const imageGeneratorById = (id: string) => imageGenerators.find((g) => g.id === id);

  // Derive the current selection from the raw variables, mirroring config.py.
  const initialVideo = (() => {
    const vp = (initial[vars.videoProvider] || defaults.video).toLowerCase();
    if (truthy(initial[vars.videoGen]) && vp !== defaults.broll) return vp;
    if (truthy(initial[vars.broll])) return defaults.broll;
    return "off";
  })();
  const initialImage = truthy(initial[vars.imageGen])
    ? (initial[vars.imageProvider] || defaults.image).toLowerCase()
    : "off";

  const [video, setVideo] = useState(initialVideo);
  const [image, setImage] = useState(initialImage);
  const [autopilot, setAutopilot] = useState(truthy(initial[vars.autopilot]));
  const [state, setState] = useState<SaveState>("idle");
  const [errorKey, setErrorKey] = useState<"unauthorized" | "failed">("failed");
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const lock = useRef(false);

  /**
   * Writes the variables. Returns null on success, or the message to show when
   * it did not go through. The caller changes what the screen shows only after
   * a null: a failed save leaves the old choice on screen, because that is what
   * the pipeline will still use.
   */
  async function save(variables: Vars): Promise<string | null> {
    if (!githubConfigured) return routingSetupHint ?? t.providers.routingNotConfigured;
    setState("saving");
    setErrorKey("failed");
    const out = await postOperator("/api/setup/variables", { variables });
    if (!out.ok) {
      const unauthorized = out.data.error === "github_unauthorized";
      setErrorKey(unauthorized ? "unauthorized" : "failed");
      setState("error");
      return unauthorized ? t.providers.routingUnauthorized : operatorFailureText(t, out, t.providers.routingFailed);
    }
    setState("saved");
    return null;
  }

  const videoVars = (id: string): Vars =>
    id === "off"
      ? { [vars.videoGen]: "0", [vars.broll]: "0" }
      : id === defaults.broll
        ? { [vars.videoProvider]: defaults.broll, [vars.broll]: "1", [vars.videoGen]: "0" }
        : { [vars.videoProvider]: id, [vars.videoGen]: "1", [vars.broll]: "0" };
  const imageVars = (id: string): Vars =>
    id === "off" ? { [vars.imageGen]: "0" } : { [vars.imageProvider]: id, [vars.imageGen]: "1" };

  const videoName = (id: string) => (id === "off" ? t.providers.routingStock : (videoProviders.find((p) => p.id === id)?.name ?? id));
  const imageName = (id: string) => (id === "off" ? t.providers.routingStock : (imageGeneratorById(id)?.name ?? id));

  /** One change at a time; the lock is set before the first await, so a second tap is ignored. */
  async function change(kind: "video" | "image", id: string) {
    if (lock.current || !githubConfigured) return;
    const current = kind === "video" ? video : image;
    if (id === current) return;
    const name = kind === "video" ? videoName(id) : imageName(id);
    const secret = id === "off" ? undefined : kind === "video" ? secretFor(id) : imageGeneratorById(id)?.secretName;
    const noKey = secret ? !configuredSet.has(secret) : false;
    lock.current = true;
    const ok = await confirm({
      title: fmt(kind === "video" ? t.ownerSafety.routeSwitchTitleVideo : t.ownerSafety.routeSwitchTitleImage, { name }),
      message: noKey ? `${t.ownerSafety.routeSwitchBody} ${t.ownerSafety.routeSwitchKeyMissing}` : t.ownerSafety.routeSwitchBody,
      confirmLabel: t.ownerSafety.routeSwitchConfirm,
      tone: "primary",
      details: [
        { label: t.ownerSafety.dNow, value: kind === "video" ? videoName(current) : imageName(current) },
        { label: t.ownerSafety.dNew, value: name },
      ],
      successMessage: t.providers.routingSaved,
      run: async () => (await save(kind === "video" ? videoVars(id) : imageVars(id))) ?? true,
    });
    lock.current = false;
    if (!ok) return;
    if (kind === "video") setVideo(id);
    else setImage(id);
  }

  async function toggleAutopilot() {
    if (lock.current || !githubConfigured) return;
    lock.current = true;
    if (!autopilot) {
      // Turning it on hands the daily topic to the machine: ask first.
      const ok = await confirm({
        title: t.ownerSafety.routeAutopilotTitle,
        message: t.ownerSafety.routeAutopilotBody,
        confirmLabel: t.ownerSafety.routeAutopilotConfirm,
        tone: "primary",
        successMessage: t.providers.routingSaved,
        run: async () => (await save({ [vars.autopilot]: "1" })) ?? true,
      });
      lock.current = false;
      if (ok) setAutopilot(true);
      return;
    }
    // Turning it off is the safe direction: no sheet, but the switch moves only once the save landed.
    const problem = await save({ [vars.autopilot]: "0" });
    lock.current = false;
    if (problem) {
      toast.error(`${problem} ${t.ownerSafety.routeNotSaved}`, { title: t.providers.routingTitle });
      return;
    }
    setAutopilot(false);
    toast.success(t.providers.routingSaved, { title: t.providers.routingTitle });
  }

  // Warn when the selected generator has no key set — it would silently fall
  // back to stock. Only meaningful for a real generator, not "Stock only".
  const videoKeyMissing = video !== "off" && (() => {
    const s = secretFor(video);
    return s ? !configuredSet.has(s) : false;
  })();
  const imageKeyMissing = image !== "off" && (() => {
    const s = imageGeneratorById(image)?.secretName;
    return s ? !configuredSet.has(s) : false;
  })();

  const selectCls = "ns-field min-w-[14rem] disabled:opacity-50";

  return (
    <section className="g2-channel" aria-labelledby="routing-title">
      {dialog}
      <div>
        <h2 id="routing-title" className="g2-h2">{t.providers.routingTitle}</h2>
        <p className="g2-sub max-w-[80ch]">{t.providers.routingHint}</p>
      </div>

      {!githubConfigured && <p className="g2-warn">{routingSetupHint ?? t.providers.routingNotConfigured}</p>}

      <div className="flex flex-col">
        {/* Video generator */}
        <div className="g2-switchrow">
          <div className="min-w-0" style={{ flexBasis: "16rem", flexGrow: 1 }}>
            <label htmlFor="route-video" className="g2-strong">
              {t.providers.routingVideo}
            </label>
            {videoKeyMissing && <p className="g2-warn mt-1">{t.providers.routingKeyNeeded}</p>}
          </div>
          <select
            id="route-video"
            value={video}
            disabled={!githubConfigured || state === "saving"}
            onChange={(e) => change("video", e.target.value)}
            className={selectCls}
          >
            <option value="off">{t.providers.routingStockShort}</option>
            {videoProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Image generator */}
        <div className="g2-switchrow">
          <div className="min-w-0" style={{ flexBasis: "16rem", flexGrow: 1 }}>
            <label htmlFor="route-image" className="g2-strong">
              {t.providers.routingImage}
            </label>
            {imageKeyMissing && <p className="g2-warn mt-1">{t.providers.routingKeyNeeded}</p>}
          </div>
          <select
            id="route-image"
            value={image}
            disabled={!githubConfigured || state === "saving"}
            onChange={(e) => change("image", e.target.value)}
            className={selectCls}
          >
            <option value="off">{t.providers.routingStockShort}</option>
            {imageGenerators.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Autopilot */}
        <div className="g2-switchrow">
          <span id="route-autopilot" className="g2-strong">
            {t.providers.routingAutopilot}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={autopilot}
            aria-labelledby="route-autopilot"
            aria-describedby="route-autopilot-word"
            disabled={!githubConfigured || state === "saving"}
            onClick={toggleAutopilot}
            className="g2-switch"
          >
            <span aria-hidden className="g2-switch-track">
              <span className="g2-switch-thumb" />
            </span>
            <span id="route-autopilot-word" className="g2-switch-word">{autopilot ? t.providers.routingOn : t.providers.routingOff}</span>
          </button>
        </div>
      </div>

      <p className="tnum text-sm" aria-live="polite">
        {state === "saving" ? (
          <span className="text-[var(--color-muted)]">{t.providers.routingSaving}</span>
        ) : state === "saved" ? (
          <span className="g2-ok">{t.providers.routingSaved}</span>
        ) : state === "error" ? (
          <span className="g2-fail">
            {errorKey === "unauthorized" ? t.providers.routingUnauthorized : t.providers.routingFailed}
          </span>
        ) : null}
      </p>
    </section>
  );
}
