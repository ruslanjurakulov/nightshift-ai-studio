import Link from "next/link";
import { Boxes } from "lucide-react";
import { modelsHubHref } from "@/lib/models-hub-view";

/**
 * One quiet line from an older section to the Models hub (at a model when one applies). Server- and client-safe (no hooks):
 * the caller passes the words and decides who sees it — every caller renders it for the platform owner only, because the hub
 * answers the 404 to anyone else (tests/models-hub-boundary.test.ts).
 */
export function HubLink({ label, model, className }: { label: string; model?: string | null; className?: string }) {
  return (
    <Link
      href={modelsHubHref(model)}
      prefetch={false}
      data-models-hub-link=""
      className={`inline-flex min-h-11 items-center gap-1.5 text-sm text-[var(--ds-accent)] underline-offset-2 hover:underline${className ? ` ${className}` : ""}`}
    >
      <Boxes aria-hidden className="size-4 shrink-0" />
      <span>{label}</span>
    </Link>
  );
}
