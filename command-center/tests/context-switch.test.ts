import { describe, expect, it } from "vitest";
import { channelSwitchHref } from "@/lib/context-switch";
import type { ChannelRow } from "@/lib/types";

const channels = [{ channel_id: "old-desk", name: "Documentary Desk" }] as ChannelRow[];
const change = (path: string, search = "") => channelSwitchHref("old-desk", channels, path, search);

describe("switching channels from a page with its own view", () => {
  it.each([
    ["/night-owl/brain", "", "/documentary-desk/brain"],
    ["/night-owl/studio", "?shelf=videos", "/documentary-desk/studio?shelf=videos"],
    ["/night-owl/studio", "?shelf=projects&kind=edit", "/documentary-desk/studio?shelf=projects&kind=edit"],
    ["/night-owl/studio", "?view=timeline&film=old-project&scene=old-scene", "/documentary-desk/studio?view=timeline"],
    ["/night-owl/studio", "?view=live&run=42&channel=night-owl", "/documentary-desk/studio?view=live"],
    ["/night-owl/studio", "?brain=3f73e999-28af-43b5-b41e-3cb3a5f44c22", "/documentary-desk/studio?ai=new"],
    ["/night-owl/studio", "?ai=new&starter=channel-research&prompt=old", "/documentary-desk/studio?ai=new"],
    ["/night-owl/research", "?topic=space+history&conversation=old&at=old", "/documentary-desk/research?topic=space+history"],
    ["/night-owl/research", "?topic=first&topic=second", "/documentary-desk/research"],
    ["/night-owl/create", "?tool=i2v&source=previous-image", "/documentary-desk/create?tool=i2v"],
    ["/night-owl/videos/v1", "", "/documentary-desk/studio?shelf=videos"],
    ["/night-owl/videos/storyboard/v1", "", "/documentary-desk/studio?shelf=videos"],
    ["/night-owl/analytics/results", "", "/documentary-desk/analytics/results"],
  ])("keeps the matching view for %s%s", (path, search, expected) => {
    expect(change(path, search)).toBe(expected);
  });
});
