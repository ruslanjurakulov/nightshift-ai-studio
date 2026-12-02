import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

export function BrainVideoLink({ title, href }: { title: string; href?: string }) {
  const text = <span dir="auto" title={title}>{title}</span>;
  return href ? (
    <Link href={href} className="brain-video-link">
      {text}<ArrowUpRight aria-hidden size={13} />
    </Link>
  ) : text;
}
