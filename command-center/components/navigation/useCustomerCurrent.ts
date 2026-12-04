"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useShell } from "@/components/shell/ShellContext";
import { sidebarCurrent } from "@/lib/navigation";

export function useCustomerCurrent() {
  const pathname = usePathname();
  const search = useSearchParams();
  const { features } = useShell();
  const view = search.get("view");
  const inChat = features.aiChat === true && !search.has("shelf") && view !== "live" && view !== "timeline" &&
    (search.get("ai") === "new" || /^[0-9a-f-]{36}$/i.test(search.get("brain") ?? ""));
  return sidebarCurrent("/" + pathname.split("/").slice(2).join("/"), inChat);
}
