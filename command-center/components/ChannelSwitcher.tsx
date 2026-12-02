"use client";

import { Check, ChevronDown } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { useI18n } from "@/lib/i18n/context";
import { selectionSlug, type ChannelSelection } from "@/lib/channels";
import { channelSwitchHref, rememberChannel } from "@/lib/context-switch";
import { navigate } from "@/lib/editor-nav";
import type { ChannelRow } from "@/lib/types";

/** The URL is the channel selection; the cookie remembers it for links that name no channel. */
export function ChannelSwitcher({ channels, selection }: { channels: ChannelRow[]; selection: ChannelSelection }) {
  const router = useRouter();
  const pathname = usePathname();
  const { t } = useI18n();

  if (channels.length < 2) return null;

  const current = channels.find((c) => c.channel_id === selection);
  const label = current ? current.name || current.channel_id : t.channels.allChannels;

  function choose(next: string) {
    if (next === selection) return;
    rememberChannel(selectionSlug(next, channels));
    // Out of (or into) the editor's project page by a full load (lib/editor-nav.ts).
    navigate(channelSwitchHref(next, channels, pathname, window.location.search), router);
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`${t.channels.switcherLabel}: ${label}`}
          className="btn-sky is-quiet pill h-10 min-w-0 max-w-[220px] gap-3 px-4"
        >
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{
            background: current ? (current.status === "ACTIVE" ? "var(--color-ok)" : "var(--color-idle)") : "var(--color-primary)",
          }} />
          <span className="truncate text-sm font-light">{label}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-[var(--color-muted)]" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          aria-label={t.channels.switcherLabel}
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-2 shadow-[var(--shadow-elevated)]"
        >
          <DropdownMenu.RadioGroup value={selection} onValueChange={choose}>
            {channels.map((channel) => (
              <DropdownMenu.RadioItem
                key={channel.channel_id}
                value={channel.channel_id}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left outline-none data-[highlighted]:bg-[var(--color-panel-2)] data-[state=checked]:text-[var(--color-primary)]"
              >
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{
                  background: channel.status === "ACTIVE" ? "var(--color-ok)" : "var(--color-idle)",
                }} />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm">{channel.name || channel.channel_id}</span>
                  <span className="tnum block break-words text-xs text-[var(--color-muted)]">{channel.niche || channel.channel_id}</span>
                </span>
                <DropdownMenu.ItemIndicator>
                  <Check aria-hidden className="size-4 shrink-0" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
