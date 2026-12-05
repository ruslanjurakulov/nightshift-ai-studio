// @vitest-environment jsdom
/**
 * Migration 0289: with 0107's second-factor gate on, the database refuses a password-only or stale owner/admin session's money,
 * price, spend-control and credential writes (NS401 from a function; 42501 or no row from a policy, told apart by asking
 * admin_aal_ok()). What would break without these: the grant form, the price editor, the invite settings, a provider top-up or
 * the channel connect showing a generic error ("server error, check the ledger", "forbidden") or, worse, a success, when the
 * one thing the owner needs is "enter your code" with the way to do it and a way out (sign out).
 */
import { jsonRes } from "./helpers/response";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { parsePrices } from "../lib/credits";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  upsert: vi.fn(),
  del: vi.fn(),
  refresh: vi.fn(),
  toast: vi.fn(),
  toastError: vi.fn(),
  fetch: vi.fn(),
  path: "/acme/credits",
}));

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, locale: "en", fmt, setLocale: () => {} }) };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }), usePathname: () => h.path }));
vi.mock("@/components/feedback/ToastProvider", () => ({
  useToast: () => ({ success: h.toast, error: h.toastError, info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/SignOutButton", () => ({ SignOutButton: () => <button type="button">Sign out</button> }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: h.rpc,
    from: () => ({ upsert: h.upsert, delete: () => ({ eq: (...a: unknown[]) => ({ select: () => h.del(...a) }) }) }),
  }),
}));

import { GrantCreditsForm } from "../components/credits/GrantCreditsForm";
import { CreditPricesEditor } from "../components/credits/CreditPricesEditor";
import { InviteAdminPanel } from "../components/credits/InviteAdminPanel";
import { PayPanel } from "../components/billing/TopupControls";
import type { ProviderView } from "../components/billing/BillingBoard";
import { VAULT_RESULTS, storeErrorResult } from "../lib/channel-tokens";
import { isSecondFactorError, refusedForSecondFactor } from "../lib/second-factor-write";

const NS401 = { error: { code: "NS401", message: "mfa_required", details: null, hint: null }, status: 400, data: null };
const aal = (ok: boolean) => ({ data: ok, error: null });

beforeEach(() => {
  h.rpc.mockReset().mockResolvedValue({ error: null });
  h.upsert.mockReset().mockResolvedValue({ error: null });
  h.del.mockReset().mockResolvedValue({ data: [{ unit: "custom_thing" }], error: null });
  h.refresh.mockReset();
  h.toast.mockReset();
  h.toastError.mockReset();
  h.fetch.mockReset().mockImplementation(async () => jsonRes({ ok: true }));
  vi.stubGlobal("fetch", h.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sheet = () => screen.getByRole("alertdialog");
const tap = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** The second-factor state: the sentence, a link to the code page that comes back to `next`, and a sign-out. */
function expectSecondFactor(next: string) {
  const box = screen.getByTestId("second-factor-notice");
  expect(box.textContent).toContain(en.ownerTruth.secondFactorNeeded);
  const link = within(box).getByRole("link", { name: en.ownerTruth.secondFactorVerify });
  expect(link.getAttribute("href")).toBe(`/login/verify?next=${encodeURIComponent(next)}`);
  expect(within(box).getByRole("button", { name: "Sign out" })).toBeTruthy();
  return box;
}

describe("GrantCreditsForm at aal1 with the gate on (grant_credits answers NS401)", () => {
  it("closes the sheet and shows the second-factor state: no success, no refresh, no 'check the ledger'", async () => {
    h.rpc.mockResolvedValueOnce(NS401);
    render(<GrantCreditsForm orgId="org-1" orgName="Acme Studio" creditsPerUsd={100} />);
    type(en.credits.grantAmount, "2500");
    await tap(screen.getByRole("button", { name: en.credits.grant }));
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.grantConfirm }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const box = expectSecondFactor("/acme/credits");
    expect(box.textContent).not.toContain(en.ownerSafety.checkLedger);
    expect(document.body.textContent).not.toContain(en.credits.granted);
    expect(document.body.textContent).not.toContain(en.ownerTruth.serverError);
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
    // The typed amount stays for the retry after the code.
    expect((screen.getByLabelText(en.credits.grantAmount) as HTMLInputElement).value).toBe("2500");
  });

  it("a grant that then goes through clears the second-factor state", async () => {
    h.rpc.mockResolvedValueOnce(NS401);
    render(<GrantCreditsForm orgId="org-1" orgName="Acme Studio" creditsPerUsd={100} />);
    type(en.credits.grantAmount, "10");
    await tap(screen.getByRole("button", { name: en.credits.grant }));
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.grantConfirm }));
    expect(screen.getByTestId("second-factor-notice")).toBeTruthy();
    await tap(screen.getByRole("button", { name: en.credits.grant }));
    expect(screen.queryByTestId("second-factor-notice")).toBeNull();
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.grantConfirm }));
    expect(screen.queryByTestId("second-factor-notice")).toBeNull();
    expect(h.toast).toHaveBeenCalledTimes(1);
  });

  it("a plain refusal (not an admin) is still worded as a refusal, not as the second factor", async () => {
    h.rpc.mockResolvedValueOnce({ error: { code: "42501", message: "only a platform owner or admin may grant credits" }, status: 403 });
    render(<GrantCreditsForm orgId="org-1" orgName="Acme Studio" creditsPerUsd={100} />);
    type(en.credits.grantAmount, "10");
    await tap(screen.getByRole("button", { name: en.credits.grant }));
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.grantConfirm }));
    expect(within(sheet()).getByRole("alert").textContent).toContain(en.ownerTruth.forbidden);
    expect(screen.queryByTestId("second-factor-notice")).toBeNull();
  });
});

describe("CreditPricesEditor (direct table writes) at aal1 with the gate on", () => {
  const prices = Object.values(
    parsePrices([
      { unit: "video_minute", credits_per_unit: 20, margin: 2, updated_at: null },
      { unit: "custom_thing", credits_per_unit: 4, margin: 0, updated_at: null },
    ]),
  );
  const show = () => render(<CreditPricesEditor prices={prices} canEdit />);
  const removeKey = () => {
    const li = screen.getAllByRole("listitem").find((r) => r.textContent?.includes("custom_thing"))!;
    return within(li).getByRole("button", { name: en.credits.removePrice });
  };

  it("a delete the policy filtered to no row, with admin_aal_ok() false, is the second factor, never 'deleted'", async () => {
    h.del.mockResolvedValueOnce({ data: [], error: null });
    h.rpc.mockResolvedValueOnce(aal(false));
    show();
    await tap(removeKey());
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.priceDeleteConfirm }));
    expect(h.rpc).toHaveBeenCalledWith("admin_aal_ok");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expectSecondFactor("/acme/credits");
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("a delete of a price that was already gone (admin_aal_ok() true) reads as done, as before", async () => {
    h.del.mockResolvedValueOnce({ data: [], error: null });
    h.rpc.mockResolvedValueOnce(aal(true));
    show();
    await tap(removeKey());
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.priceDeleteConfirm }));
    expect(screen.queryByTestId("second-factor-notice")).toBeNull();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  const save = async () => {
    fireEvent.change(screen.getByPlaceholderText(en.credits.unitPh), { target: { value: "video_minute" } });
    fireEvent.change(screen.getByPlaceholderText(en.credits.ratePh), { target: { value: "25" } });
    fireEvent.change(screen.getByPlaceholderText(en.credits.marginPh), { target: { value: "2" } });
    await tap(screen.getByRole("button", { name: en.credits.savePrice }));
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.priceSaveConfirm }));
  };

  it("a 42501 on save with admin_aal_ok() false is the second factor, not 'not allowed'", async () => {
    h.upsert.mockResolvedValueOnce({ error: { code: "42501", message: "new row violates row-level security policy" }, status: 403 });
    h.rpc.mockResolvedValueOnce(aal(false));
    show();
    await save();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expectSecondFactor("/acme/credits");
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("a 42501 on save with admin_aal_ok() unreadable keeps the refusal's own words", async () => {
    h.upsert.mockResolvedValueOnce({ error: { code: "42501", message: "new row violates row-level security policy" }, status: 403 });
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "not found" } });
    show();
    await save();
    expect(within(sheet()).getByRole("alert").textContent).toBe(en.ownerTruth.forbidden);
    expect(screen.queryByTestId("second-factor-notice")).toBeNull();
  });
});

describe("InviteAdminPanel at aal1 with the gate on (set_friend_invite_settings answers NS401)", () => {
  const admin = {
    enabled: false, requiredJoins: 3, rewardCredits: 50, dailyRewardCap: 10, linkHourlyCap: 20,
    links: 0, joins: 0, rewards: 0, creditsToday: 0, rewardsToday: 0, pending: 0,
  };
  it("shows the second-factor state, not 'saved' and not 'could not save'", async () => {
    h.rpc.mockResolvedValueOnce(NS401);
    render(<InviteAdminPanel admin={admin as never} />);
    await tap(screen.getByRole("button", { name: en.invite.adminSave }));
    expectSecondFactor("/acme/credits");
    expect(document.body.textContent).not.toContain(en.invite.adminSaved);
    expect(document.body.textContent).not.toContain(en.invite.adminSaveFailed);
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe("PayPanel at aal1 with the gate on (/api/billing/topup answers 401 mfa_required)", () => {
  const provider: ProviderView = {
    id: "elevenlabs", name: "ElevenLabs", payUrl: "https://elevenlabs.io/billing", unitLabel: "characters", keySet: true,
    price: null, units30: 0, usdPerDay: null, apiBalance: null, ledgerUsd: null, balanceUsd: null, daysLeft: null,
    lowBalanceDays: 7, includeInBulk: true, cardSaved: false, autoRecharge: false,
  };
  it("closes the sheet and shows the second-factor state; the payment is not marked recorded", async () => {
    h.path = "/acme/billing";
    h.fetch.mockImplementation(async () => jsonRes({ error: "mfa_required" }, 401));
    render(<PayPanel p={provider} suggested={50} onDone={h.refresh} />);
    await tap(screen.getByRole("button", { name: en.billing.payDone }));
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.topupConfirm }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expectSecondFactor("/acme/billing");
    expect(screen.queryByRole("button", { name: en.billing.payRecorded })).toBeNull();
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
    h.path = "/acme/credits";
  });

  it("a setting refused for the second factor is put back and shows the state, not a toast", async () => {
    h.path = "/acme/billing";
    h.fetch.mockImplementation(async () => jsonRes({ error: "mfa_required" }, 401));
    render(<PayPanel p={provider} suggested={50} onDone={h.refresh} />);
    const box = screen.getByRole("checkbox", { name: en.billing.cardSaved }) as HTMLInputElement;
    await tap(box);
    expect(box.checked).toBe(false);
    expectSecondFactor("/acme/billing");
    expect(h.toastError).not.toHaveBeenCalled();
    h.path = "/acme/credits";
  });
});

describe("the shared reading of the refusal", () => {
  it("NS401 is the second factor; 42501 and a missing code are not", () => {
    expect(isSecondFactorError({ code: "NS401" })).toBe(true);
    expect(isSecondFactorError({ code: "42501" })).toBe(false);
    expect(isSecondFactorError(null)).toBe(false);
  });

  it("only a readable false from admin_aal_ok() is the second factor; an error or a throw is not known", async () => {
    expect(await refusedForSecondFactor({ rpc: async () => aal(false) })).toBe(true);
    expect(await refusedForSecondFactor({ rpc: async () => aal(true) })).toBe(false);
    expect(await refusedForSecondFactor({ rpc: async () => ({ data: false, error: { code: "PGRST202" } }) })).toBe(false);
    expect(await refusedForSecondFactor({ rpc: async () => ({ data: null, error: null }) })).toBe(false);
    expect(await refusedForSecondFactor({ rpc: () => Promise.reject(new Error("offline")) })).toBe(false);
  });

  it("the operator channel connect reads NS401 as mfa_required, worded in all three languages", () => {
    expect(storeErrorResult({ code: "NS401", message: "mfa_required" })).toBe("mfa_required");
    expect(VAULT_RESULTS).toContain("mfa_required");
    for (const dict of [en, ru, uz]) {
      expect(dict.channelTokens.results.mfa_required).toBeTruthy();
      expect(dict.ownerTruth.secondFactorNeeded).toBeTruthy();
      expect(dict.ownerTruth.secondFactorVerify).toBeTruthy();
    }
    expect(ru.ownerTruth.secondFactorNeeded).not.toBe(en.ownerTruth.secondFactorNeeded);
    expect(uz.ownerTruth.secondFactorNeeded).not.toBe(en.ownerTruth.secondFactorNeeded);
  });
});
