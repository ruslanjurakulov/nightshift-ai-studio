import { createClient } from "@/lib/supabase/server";
import { ErrorState } from "@/components/ReadError";
import { readFailed } from "@/lib/readState";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { Section, Note } from "@/components/g3/Section";
import { getDictionary } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { getChannelContext } from "@/lib/channels-server";
import { channelPath, isScoped, scopeQuery } from "@/lib/channels";
import { resolveCurrentOrgRole } from "@/lib/auth/org-roles";
import { atLeast } from "@/lib/auth/roles-shared";
import { getOrgContext } from "@/lib/orgs-server";
import { loadStyleContext } from "@/lib/server/style-kits";
import { StyleSections } from "@/components/studio/StyleSections";
import { deriveAdvisory } from "@/lib/advisory";
import { PresetGallery } from "@/components/studio/PresetGallery";
import type { SystemEventRow } from "@/lib/types";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Brand look, at /studio/look since Nightshift Studio took /studio (docs/studio/STUDIO_IA.md §9.1):
 * the Studio home's Channel look chip opens it, one click from where the old bookmark lands.
 * (Formerly "Studio Canvas": "Studio" also named the hub and Character Studio) — the channel's visual identity in one place: a gallery of
 * style presets (the same catalog the bot expands, modules/style_presets.py)
 * and the autopilot's latest auto-picked topic. Applying a preset writes it to
 * the scoped channel; the pipeline reads that as the channel's base visual style
 * (main.py, effective_visual_style channel default), so the whole look follows.
 *
 * Below them, the organization's style kits and characters (migration 0047):
 * looks and recurring subjects built from its own media library. Generations
 * made on the Create page use them (a kit picked as the Style, @names in the
 * words — migration 0048); the autonomous video pipeline does not read them yet.
 */
export default async function BrandLookPage() {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t } = await getDictionary();
  const { selection, channels, scope, slug } = await getChannelContext();
  const [org, role] = await Promise.all([getOrgContext(), resolveCurrentOrgRole()]);
  const canEdit = atLeast(role, "editor");

  const supabase = await createClient();
  let events: SystemEventRow[] = [];
  let failed = false;
  if (supabase) {
    const res = await scopeQuery(
      supabase.from("system_events").select("*"),
      scope,
      { nullIsGlobal: true },
    )
      .order("ts", { ascending: false })
      .limit(500);
    failed = readFailed(res);
    events = (res.data as SystemEventRow[]) ?? [];
  }
  const agent = deriveAdvisory(events).agent;
  // Read as the member (RLS): before 0047 is applied this is "not enabled",
  // and a failed read says so — never an empty grid that reads as "none yet".
  const style = org.current ? await loadStyleContext(org.current.id, { urls: true }) : null;

  // Applying a preset needs exactly one channel to write to. When a single
  // channel is in view, find its row; "All channels" leaves this null and the
  // gallery disables its buttons rather than writing to a channel it can't name.
  const scopedChannel = isScoped(selection)
    ? channels.find((c) => c.channel_id === selection)
    : undefined;
  const agentConfig = (scopedChannel?.agent_config ?? {}) as Record<string, unknown>;
  const currentStyle =
    typeof agentConfig.visual_style_prompt === "string" ? agentConfig.visual_style_prompt : "";
  const channelKitId =
    typeof scopedChannel?.default_style_kit_id === "string" ? scopedChannel.default_style_kit_id : null;
  const styleNote = !org.current
    ? t.styleKits.noOrg
    : !style?.available
      ? t.styleKits.notEnabled
      : style.error
        ? t.styleKits.readFailed
        : null;

  return (
    <div className="rhythm ns-open stagger-enter">
      <PageHeader icon="brandLook" title={t.studio.title} subtitle={t.studio.subtitle} />

      {/* Style presets: the desk. Applied to the scoped channel */}
      <PresetGallery
        key={scopedChannel?.channel_id ?? "all"}
        canEdit={canEdit}
        channelId={scopedChannel?.channel_id ?? null}
        currentStyle={currentStyle}
        agentConfig={agentConfig}
      />

      {/* Autopilot: the day's auto-picked topic */}
      <Section title={t.studio.autopilotTitle}>
        {failed ? (
          <ErrorState compact />
        ) : agent && agent.topic ? (
          <div className="flex max-w-[62ch] flex-col gap-1.5">
            <p className="m-0 text-sm text-[var(--color-muted)]">{t.studio.autopilotOnTopic}</p>
            <p className="m-0 text-xl font-semibold text-[var(--color-fg)]">{agent.topic}</p>
            {agent.rationale && <p className="m-0 text-base text-[var(--color-muted)]">{agent.rationale}</p>}
            <p className="tnum m-0 text-sm text-[var(--color-muted)]">
              {(agent.videoProvider || t.common.dash) + " · " + (agent.voiceProvider || t.common.dash)}
            </p>
          </div>
        ) : (
          <p className="m-0 max-w-[62ch] text-base text-[var(--color-muted)]">{t.studio.autopilotNone}</p>
        )}
      </Section>

      {/* Style kits and characters: built from the organization's library (0047) */}
      {styleNote || !org.current || !style ? (
        <Note>{styleNote}</Note>
      ) : (
        <StyleSections
          key={`${org.current.id}:${scopedChannel?.channel_id ?? ""}:${canEdit}`}
          canEdit={canEdit}
          orgId={org.current.id}
          initialKits={style.kits}
          initialCharacters={style.characters}
          channelId={scopedChannel?.channel_id ?? null}
          channelKitId={channelKitId}
          libraryHref={channelPath(slug, "/library")}
        />
      )}
    </div>
  );
}
