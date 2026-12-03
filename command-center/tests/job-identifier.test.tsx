// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/feedback/ToastProvider";
import { JobIdentifier } from "@/components/jobs/JobIdentifier";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const id = "render-night-owl-4dfb285d-5667-42be-c156-e5fda4ccdfe1-encode-2";

function renderIdentifier() {
  render(
    <I18nProvider locale="en">
      <ToastProvider>
        <JobIdentifier value={id} />
        <button type="button">Next action</button>
      </ToastProvider>
    </I18nProvider>,
  );
  return screen.getByRole("button", { name: `Copy ${id}` });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("makes an entire identifier selectable when the clipboard is blocked", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("Clipboard blocked")).mockResolvedValueOnce(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const copy = renderIdentifier();
  copy.focus();
  fireEvent.click(copy);

  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: en.jobs.manualCopyLabel });
  expect(field.readOnly).toBe(true);
  expect(field.value).toBe(id);
  expect(document.activeElement).toBe(field);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(id.length);
  const notice = screen.getByText(en.ux.copyFailed);
  expect(notice.getAttribute("role")).toBe("status");
  expect(field.getAttribute("aria-describedby")).toBe(notice.id);
  expect(notice.closest(".toast-viewport")).toBeNull();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(id);

  copy.focus();
  fireEvent.click(copy);
  await screen.findByText(en.ux.copied);
  expect(document.activeElement).toBe(copy);
  expect(screen.queryByText(en.ux.copyFailed)).toBeNull();
  expect(writeText).toHaveBeenCalledTimes(2);
});

it("keeps focus on a new control if the clipboard responds late", async () => {
  let rejectCopy!: (error: Error) => void;
  const response = new Promise<void>((_, reject) => { rejectCopy = reject; });
  vi.stubGlobal("navigator", { clipboard: { writeText: () => response } });
  const copy = renderIdentifier();
  copy.focus();
  fireEvent.click(copy);
  const next = screen.getByRole("button", { name: "Next action" });
  next.focus();

  await act(async () => { rejectCopy(new Error("Clipboard blocked")); });
  await screen.findByRole("textbox", { name: en.jobs.manualCopyLabel });
  expect(document.activeElement).toBe(next);
});

it("keeps the standard copy result compact when the clipboard works", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const copy = renderIdentifier();
  fireEvent.click(copy);
  await waitFor(() => expect(screen.getByText(en.ux.copied)).toBeTruthy());
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(id);
});
