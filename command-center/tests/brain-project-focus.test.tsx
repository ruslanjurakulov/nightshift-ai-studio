// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BrainProjectCard } from "@/components/brain/BrainDashboard";
import type { BrainProjectRead } from "@/lib/brain/dashboard";
import { coerceFilmList } from "@/lib/films";
import { I18nProvider } from "@/lib/i18n/context";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => "/science/brain",
}));

afterEach(() => {
  cleanup();
  refresh.mockClear();
});

const [project] = coerceFilmList([{
  id: "0f000000-0000-4000-8000-00000000000f",
  channel_id: "science",
  title: "Sky Atlas",
  status: "draft",
  language: "en",
  aspect: "16:9",
  target_seconds: 60,
}]);

function dashboard(read: BrainProjectRead) {
  return (
    <I18nProvider locale="en">
      <button type="button">Open channel tools</button>
      <BrainProjectCard read={read} />
    </I18nProvider>
  );
}

it.each([false, true])("restores focus after the project read succeeds, with focus moved: %s", (focusMoved) => {
  const { rerender } = render(dashboard({ state: "failed" }));
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  expect(refresh).toHaveBeenCalledOnce();
  const tools = screen.getByRole("button", { name: "Open channel tools" });
  if (focusMoved) tools.focus();

  rerender(dashboard({ state: "ok", project }));

  expect(document.activeElement).toBe(focusMoved ? tools : screen.getByRole("link", { name: "Open storyboard" }));
});
