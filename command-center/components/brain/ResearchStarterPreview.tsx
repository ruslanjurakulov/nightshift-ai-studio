import "server-only";
import { createClient } from "@/lib/supabase/server";
import { readChannelFacts } from "@/lib/server/brain/facts";
import { researchContextFor } from "@/lib/brain/research-context";
import { channelPath } from "@/lib/channels";
import type { AiChatDictionary } from "@/lib/i18n/ai-chat/en";
import { ResearchSourcesList } from "./ResearchSourcesList";

export async function ResearchStarterPreview({ channelId, channelSlug, labels, locale }: {
  channelId: string;
  channelSlug: string;
  labels: AiChatDictionary["researchContext"];
  locale: string;
}) {
  // The turn uses the same reader and bounds the input the same way. Only the source metadata is rendered here.
  const supabase = await createClient().catch(() => null);
  const facts = supabase ? await readChannelFacts(supabase, channelId, "").catch(() => null) : null;
  const context = facts ? researchContextFor(facts) : undefined;
  const copy = labels.preview;

  return (
    <details className="chat-note min-w-0">
      <summary className="cursor-pointer min-h-11 content-center">{copy.title}</summary>
      {context
        ? <ResearchSourcesList context={context} labels={labels} locale={locale} />
        : <p>{!facts || facts.state === "unknown" ? copy.unavailable : copy.empty}</p>}
      <p>{copy.recheck}</p>
      <a href={channelPath(channelSlug, "/research")} target="_blank" rel="noopener noreferrer" className="chat-meter-link">
        {copy.openResearch}<span className="sr-only"> {copy.newTab}</span>
      </a>
    </details>
  );
}
