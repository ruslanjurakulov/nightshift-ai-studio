"use client";

import { useI18n } from "@/lib/i18n/context";

export type ScenarioOption = {
  title: string;
  idea: string;
  conflict?: string;
  facts: string;
  cost: { text: string; messages: number } | null;
};

export function ScenarioChoice({ option, disabled, onChoose }: {
  option: ScenarioOption;
  disabled: boolean;
  onChoose: () => void;
}) {
  const { t, fmt } = useI18n();
  const { chooseThis, chooseThisNamed } = t.aiChat;
  return (
    <article className="studio-field flex h-full min-w-0 flex-col gap-1 p-3 [overflow-wrap:anywhere]">
      <h3 className="text-sm font-semibold text-[var(--color-fg)]">{option.title}</h3>
      <p className="text-sm">{option.idea}</p>
      {option.conflict && <p className="text-xs text-[var(--color-muted)]">{option.conflict}</p>}
      <p className="text-xs text-[var(--color-muted)]">{option.facts}</p>
      {option.cost && <p className="text-xs text-[var(--color-muted)]" data-plan-turns={option.cost.messages}>{option.cost.text}</p>}
      <button type="button" className="btn-quiet mt-1 min-h-11 px-4 text-sm" disabled={disabled}
        aria-label={fmt(chooseThisNamed, { title: option.title })} onClick={onChoose}>{chooseThis}</button>
    </article>
  );
}
