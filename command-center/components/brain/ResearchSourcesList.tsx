import type { ReactNode } from "react";
import { LocalTime } from "@/components/ui/LocalTime";
import { RESEARCH_CONTEXT_KINDS, type ResearchContext } from "@/lib/brain/research-context";
import type { AiChatDictionary } from "@/lib/i18n/ai-chat/en";

export function ResearchSourcesList({ context, labels, locale, renderLink }: {
  context: ResearchContext;
  labels: AiChatDictionary["researchContext"];
  locale: string;
  renderLink?: (kind: (typeof RESEARCH_CONTEXT_KINDS)[number]) => ReactNode;
}) {
  return (
    <ul className="grid list-disc gap-2 ps-4 pb-2">
      {RESEARCH_CONTEXT_KINDS.map((kind) => {
        const entry = context[kind];
        if (!entry) return null;
        return (
          <li key={kind}>
            <p>{labels[kind]} · {labels[entry.source]}</p>
            {entry.asOf ? (
              <p>{kind === "comments" ? labels.lastComment : labels.latestSnapshot} · <LocalTime iso={entry.asOf} locale={locale} /></p>
            ) : <p>{labels.unknownDate}</p>}
            {entry.refreshing && <p>{labels.refreshing}</p>}
            {renderLink?.(kind)}
          </li>
        );
      })}
    </ul>
  );
}
