// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddChannelWizard } from "@/components/channels/AddChannelWizard";
import type { OperatorResult } from "@/lib/operator-post";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";

const postOperator = vi.hoisted(() => vi.fn());
vi.mock("@/lib/operator-post", () => ({ postOperator }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/chronos-history/channels/new",
}));

const labels = en.channels;
const proof = {
  channelId: "UCaaaaaaaaaaaaaaaaaaaaaa",
  title: "Fixture Channel Alpha",
  customUrl: "@fixture-alpha",
  thumbnail: "",
  subscribers: null,
  videos: "3",
  views: "42",
};
const verified: OperatorResult = { ok: true, status: 200, data: proof };
const next = () => screen.getByRole<HTMLButtonElement>("button", { name: labels.next, exact: true });
const back = () => screen.getByRole<HTMLButtonElement>("button", { name: labels.back, exact: true });
const step = () => screen.getByRole("listitem", { current: "step" });
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

function start() {
  render(
    <I18nProvider locale="en">
      <AddChannelWizard keyNames={null} youtubeNames={{ dataKey: "fixture-data", clientSecret: "fixture-secret", channelId: "fixture-channel" }} />
    </I18nProvider>,
  );
  change(screen.getByRole("textbox", { name: labels.name }), "Fixture Channel Alpha");
}

function advance(times: number) {
  for (let i = 0; i < times; i += 1) fireEvent.click(next());
}

function connect() {
  start();
  advance(5);
  change(screen.getByLabelText(new RegExp(labels.keyYoutubeData)), "synthetic-unit-fixture-key");
  advance(2);
  return {
    handle: screen.getByRole("textbox", { name: labels.handle }),
    id: screen.getByRole<HTMLInputElement>("textbox", { name: /YouTube channel id/ }),
    confirm: screen.getByRole("button", { name: labels.verify }),
  };
}

beforeEach(() => {
  postOperator.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ configured: false }))));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("manual channel wizard", () => {
  it("focuses the newly shown step in both directions", () => {
    start();
    next().focus();
    fireEvent.click(next());
    expect(step().textContent).toContain(labels.stepNiche);
    expect(document.activeElement).toBe(step());
    expect(step().getAttribute("tabindex")).toBe("-1");

    back().focus();
    fireEvent.click(back());
    expect(step().textContent).toContain(labels.stepIdentity);
    expect(document.activeElement).toBe(step());
  });

  it.each(["24", "-1", "1.5"])("keeps the schedule step open for invalid hour %s", (value) => {
    start();
    advance(4);
    const hour = screen.getByRole("spinbutton", { name: labels.scheduleHour });
    change(hour, value);
    expect(next().disabled).toBe(true);
    expect(hour.getAttribute("aria-invalid")).toBe("true");
    const error = screen.getByText(labels.scheduleHourInvalid);
    expect(hour.getAttribute("aria-describedby")).toBe(error.id);
    fireEvent.click(next());
    expect(step().textContent).toContain(labels.stepSchedule);

    change(hour, "");
    expect(next().disabled).toBe(false);
    fireEvent.click(next());
    expect(step().textContent).toContain(labels.stepKeys);
  });

  it("clears the old proof and the filled id when the user enters a new handle", async () => {
    postOperator.mockResolvedValue(verified);
    const { handle, id, confirm } = connect();
    change(handle, "@fixture-alpha");
    fireEvent.click(confirm);
    await screen.findByText(labels.verified);
    expect(id.value).toBe(proof.channelId);
    expect(next().disabled).toBe(false);

    change(handle, "@fixture-beta");
    expect(screen.queryByText(labels.verified)).toBeNull();
    expect(id.value).toBe("");
    expect(next().disabled).toBe(true);
    fireEvent.click(confirm);
    await screen.findByText(labels.verified);
    expect(postOperator.mock.lastCall?.[1]).toMatchObject({ channelId: "", handle: "@fixture-beta" });
  });

  it("does not apply a verification reply for details that have since changed", async () => {
    let resolve!: (value: OperatorResult) => void;
    postOperator.mockReturnValueOnce(new Promise<OperatorResult>((done) => { resolve = done; }));
    const { handle, id, confirm } = connect();
    change(handle, "@fixture-alpha");
    confirm.focus();
    fireEvent.click(confirm);
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(confirm);

    change(id, "UCbbbbbbbbbbbbbbbbbbbbbb");
    expect((handle as HTMLInputElement).value).toBe("");
    await act(async () => resolve(verified));
    expect(screen.queryByText(labels.verified)).toBeNull();
    expect(id.value).toBe("UCbbbbbbbbbbbbbbbbbbbbbb");
    expect(next().disabled).toBe(true);
  });

  it("requires reconfirmation after the verification key changes", async () => {
    postOperator.mockResolvedValue(verified);
    const { handle, confirm } = connect();
    change(handle, "@fixture-alpha");
    fireEvent.click(confirm);
    await screen.findByText(labels.verified);
    fireEvent.click(back());
    fireEvent.click(back());
    change(screen.getByLabelText(new RegExp(labels.keyYoutubeData)), "another-synthetic-fixture-key");
    advance(2);
    expect(screen.queryByText(labels.verified)).toBeNull();
    expect(next().disabled).toBe(true);
  });
});
