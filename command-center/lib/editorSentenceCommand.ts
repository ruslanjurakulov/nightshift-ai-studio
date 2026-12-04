import type { EditorAsset } from "@/lib/editor";
import type { SentencePlan } from "@/lib/editorSentencePlan";

const cutSentence = /^(?:(?:cut|remove) (?:this |the )?(?:sentence|line)|(?:shu |bu )?(?:jumla|gap)ni (?:kes|olib tashla)|(?:вырежи|удали) (?:это |эту )?(?:предложение|фразу))$/u;
const cutPause = /^(?:(?:cut|remove) (?:the )?(?:pause|gap)(?: before (?:this |the )?(?:sentence|line))?|(?:jumladan oldingi |gapdan oldingi )?(?:pauza|tanaffus)ni (?:kes|olib tashla)|(?:вырежи|удали) паузу(?: перед (?:фразой|предложением))?)$/u;
const placeSound = /^(?:(?:add|place) (?:sound |sfx )?\u0000|\u0000(?: ni|ni)? (?:qo'sh|joylashtir)|(?:добавь|поставь) (?:звук )?\u0000)$/u;

/** Read complete clauses only. A partially recognised instruction must never produce an executable plan. */
export function readSentenceCommand(text: string, cueId: string, files: readonly EditorAsset[]):
  SentencePlan | { problem: "commandHelp" | "unknownSound" } {
  const sounds: string[] = [];
  const fail = { problem: "commandHelp" } as const;
  if (!cueId || text.length > 500 || text.includes("\u0000")) return fail;
  const command = text.replace(/"([^"\n]+)"|“([^”\n]+)”|«([^»\n]+)»/gu, (_, a, b, c) => {
    sounds.push(a ?? b ?? c);
    return "\u0000";
  }).trim().toLowerCase().replace(/[ʻʼ’‘`]/gu, "'").replace(/[.!]$/u, "").replace(/\s+/gu, " ");
  const plan: SentencePlan = { cueId, cut: false, soundId: "" };
  for (const part of command.split(/\s*(?:,\s*(?:(?:and|va|и)\s+)?|\s+(?:and|va|и)\s+)\s*/u)) {
    if (cutSentence.test(part) || cutPause.test(part)) {
      if (plan.cut) return fail;
      plan.cut = true;
      plan.pause = cutPause.test(part);
    } else if (placeSound.test(part) && sounds.length === 1 && !plan.soundId) {
      const name = sounds[0].trim().normalize().toLowerCase();
      const matches = files.filter(f => f.kind === "audio" && f.name?.trim().normalize().toLowerCase() === name);
      if (matches.length !== 1) return { problem: "unknownSound" };
      plan.soundId = matches[0].id;
    } else return fail;
  }
  return plan;
}
