import "server-only";
import { headers } from "next/headers";
import { ALL_CHANNELS_SLUG, CHANNEL_HEADER, PATH_HEADER, channelPath } from "@/lib/channels";
import { ownerToolAt, ownerToolHref } from "@/lib/owner-console/tool-routes";

/** The channel segment of the current URL, for Server Components. */
export async function getChannelSlug(): Promise<string> {
  return (await headers()).get(CHANNEL_HEADER) || ALL_CHANNELS_SLUG;
}

/** A link that stays on the current channel, for Server Components. */
export async function getChannelPath(): Promise<(section: string) => string> {
  const store = await headers();
  const ownerTool = ownerToolAt(store.get(PATH_HEADER) ?? "");
  const slug = ownerTool ? ALL_CHANNELS_SLUG : store.get(CHANNEL_HEADER) || ALL_CHANNELS_SLUG;
  return (section: string) => {
    const href = section.startsWith("/") ? section : "/" + section;
    const ownerHref = ownerTool ? ownerToolHref(href) : href;
    return ownerHref !== href ? ownerHref : channelPath(slug, href);
  };
}
