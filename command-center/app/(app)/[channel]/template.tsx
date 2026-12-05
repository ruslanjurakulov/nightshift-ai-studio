import { SectionShell } from "@/components/SectionShell";

/**
 * A template remounts on navigation so the workspace frame can animate each
 * new section as it arrives.
 */
export default function SectionTemplate({ children }: { children: React.ReactNode }) {
  return <SectionShell>{children}</SectionShell>;
}
