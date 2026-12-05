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

export function OwnerLinkStatus({ indicator, opening, size = 15 }: { indicator?: ReactNode; opening: string; size?: number }) {
  const { pending } = useLinkStatus();
  // Keep the absolutely positioned announcement inside a horizontally scrolling menu.
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <span aria-hidden>
        {pending ? <LoaderCircle size={size} className="oc-tool-spinner text-[var(--color-primary)] motion-safe:animate-spin" /> : indicator}
      </span>
      <span role="status" className="sr-only">{pending ? opening : ""}</span>
    </span>
  );
}

/** Preserve the same link target and name throughout a Next.js navigation. */
export function OwnerToolLink({
  label, opening, children = label, indicator = <ArrowUpRight size={14} />, className = "oc-tool", ...props
}: Props) {
  return (
    <Link {...props} className={className} aria-label={label}>
      {children}
      <OwnerLinkStatus indicator={indicator} opening={opening} />
    </Link>
  );
}
