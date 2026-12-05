import { getDictionary } from "@/lib/i18n/server";
import { configHints } from "@/lib/server/config-hints";
import { fmt } from "@/lib/i18n";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadModelsHub } from "@/lib/server/models-hub";
import { OwnerPage } from "@/components/owner-console/OwnerPage";
import { StateBlock } from "@/components/states/StateBlock";
import { ErrorState } from "@/components/ReadError";
import { AsOfLine, ModelsHub } from "@/components/models-hub/ModelsHub";
import type { HubDoc } from "@/lib/models-hub-view";
import { SecondFactorActions } from "@/components/auth/SecondFactorActions";
// The balance form (components/owner-analytics/CostForms) draws with the owner-analytics classes (oa-picker, oa-slider,
// oa-chip). Next loads a route's CSS only from what that route imports: opened directly, without this the form is unstyled.
import "@/app/(app)/[channel]/owner-analytics/owner-analytics.css";

export const dynamic = "force-dynamic";

/**
 * Owner Console — Models: every model with its sale state, customer price, vendor cost, vendor balance, probes, terms and
 * recent failures, on one screen (the owner asked for one place instead of five sections).
 *
 * The owner check comes first and nothing is read before it: anyone but the platform owner gets the 404 (and the second
 * factor is asked again here, requireOwnerConsole). Vendor prices and provider names are on this page because it is the
 * owner's; no customer route links here. Every read is an existing one and every control posts to an existing audited route
 * (lib/server/models-hub.ts, components/models-hub/HubDetail.tsx). Nothing on this page spends, publishes or renders.
 */
export default async function OwnerModelsHub() {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const h = t.modelsHub;
  const head = { title: t.ownerConsole.sections.models.title, subtitle: t.ownerConsole.sections.models.subtitle };
  const load = await loadModelsHub();

  if (load.state !== "ok") {
    return (
      <OwnerPage {...head}>
        {load.state === "failed" ? (
          <ErrorState message={h.page.failed} />
        ) : (
          <StateBlock tone="warn" role="status">
            {load.state === "missing" ? h.page.missing : load.state === "forbidden" ? h.page.forbidden : h.page.notConfigured}
          </StateBlock>
        )}
      </OwnerPage>
    );
  }
  const { doc } = load;
  if (doc.models.length === 0) {
    return (
      <OwnerPage {...head}>
        <StateBlock role="status">{h.page.empty}</StateBlock>
      </OwnerPage>
    );
  }
  const keys = Object.keys(doc.reads) as (keyof HubDoc["reads"])[];
  const unread = keys.filter((k) => doc.reads[k] === "failed");
  // 0286: balances and model activity refused this session for its code. Those sections say "could not be read"; this says why
  // and how out, so a refusal never reads as a provider with no balance or a model with no jobs.
  const coded = keys.filter((k) => doc.reads[k] === "second_factor");
  return (
    <OwnerPage {...head} actions={<AsOfLine iso={doc.asOf} />}>
      {coded.length > 0 && (
        <div data-testid="hub-second-factor">
          <StateBlock
            tone="warn"
            role="alert"
            actions={
              <SecondFactorActions
                // The page itself, never its query: the hub's server side does not read ?model= (MH-2). The open model is the
                // browser's, and the page reopens on the list.
                next="/owner/models"
                verifyLabel={t.ownerAnalytics.verifySecondFactor}
                linkClassName="btn-sky pill h-9 px-3 text-xs"
              />
            }
          >
            {t.ownerAnalytics.needsSecondFactor} ({coded.map((k) => h.readNames[k]).join(", ")})
          </StateBlock>
        </div>
      )}
      {unread.length > 0 && (
        <div data-testid="hub-partial">
          <StateBlock tone="warn" compact role="status">
            {fmt(h.partial, { sections: unread.map((k) => h.readNames[k]).join(", ") })}
          </StateBlock>
        </div>
      )}
      {/* The page is the owner's (requireOwnerConsole above), so the server switches' variable names may be handed down; the shared
          dictionary says the same in plain words for anyone else's bundle. */}
      <ModelsHub doc={doc} hints={configHints(locale)?.modelsHub ?? null} />
    </OwnerPage>
  );
}
