"use client";

import { ArrowUpRight, LoaderCircle } from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import type { ComponentProps, ReactNode } from "react";

type Props = Omit<ComponentProps<typeof Link>, "aria-label" | "children"> & {
  label: string;
  opening: string;
  children?: ReactNode;
  indicator?: ReactNode;
};

function ToolLinkStatus({ indicator, opening }: { indicator: ReactNode; opening: string }) {
  const { pending } = useLinkStatus();
  return (
    <>
      <span aria-hidden className="inline-grid size-[15px] shrink-0 place-items-center">
        {pending ? <LoaderCircle size={15} className="oc-tool-spinner text-[var(--color-primary)] motion-safe:animate-spin" /> : indicator}
      </span>
      <span role="status" className="sr-only">{pending ? opening : ""}</span>
    </>
  );
}

/** Preserve the same link target and name throughout a Next.js navigation. */
export function OwnerToolLink({
  label, opening, children = label, indicator = <ArrowUpRight size={14} />, className = "oc-tool", ...props
}: Props) {
  return (
    <Link {...props} className={className} aria-label={label}>
      {children}
      <ToolLinkStatus indicator={indicator} opening={opening} />
    </Link>
  );
}
