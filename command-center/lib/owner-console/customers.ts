import { bucketKey, bucketKeys, inWindow, type MoneyRow } from "@/lib/owner-analytics/money";
import { rate, type PersonRow } from "@/lib/owner-analytics/people";
import { bucketFor, tashkentDay, type Period } from "@/lib/owner-analytics/period";

/** The source records signup and first payment dates, so these are cumulative account counts. */
export function customerGrowth(people: PersonRow[], period: Period) {
  const bucket = bucketFor(period.days);
  const points = new Map(bucketKeys(period).map((x) => [x, { x, accounts: 0, firstPaid: 0, newAccounts: 0 }]));
  const from = Date.parse(period.from);
  const to = Date.parse(period.to);
  let accounts = 0;
  let firstPaid = 0;
  for (const person of people) {
    if (person.internal || !person.confirmed) continue;
    const joined = Date.parse(person.signedUpAt);
    if (!Number.isFinite(joined) || joined >= to) continue;
    if (joined < from) accounts++;
    else {
      const point = points.get(bucketKey(tashkentDay(new Date(joined)), bucket));
      if (point) point.newAccounts++;
    }
    if (person.firstPaymentAt === null) continue;
    const paid = Date.parse(person.firstPaymentAt);
    if (!Number.isFinite(paid) || paid < joined || paid >= to) continue;
    if (paid < from) firstPaid++;
    else {
      const point = points.get(bucketKey(tashkentDay(new Date(paid)), bucket));
      if (point) point.firstPaid++;
    }
  }
  let newAccounts = 0;
  return Array.from(points.values(), (point) => {
    accounts += point.newAccounts;
    firstPaid += point.firstPaid;
    newAccounts += point.newAccounts;
    return { x: point.x, accounts, firstPaid, newAccounts };
  });
}

export function customerPurchases(rows: MoneyRow[], period: Pick<Period, "from" | "to">) {
  const sales = rows.filter((row) => !row.internal && row.event === "sale" && inWindow(row, period));
  const paymentsByWorkspace = new Map<string, Set<string>>();
  for (const row of sales) {
    if (row.orgRef === null) continue;
    const payments = paymentsByWorkspace.get(row.orgRef) ?? new Set<string>();
    payments.add(JSON.stringify([row.provider, row.paymentRef]));
    paymentsByWorkspace.set(row.orgRef, payments);
  }
  const buyers = paymentsByWorkspace.size;
  const repeat = Array.from(paymentsByWorkspace.values()).filter((payments) => payments.size > 1).length;
  const subscriptions = sales.filter(({ kind }) => kind === "plan")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 3)
    .map(({ at, item, charge, currency, amountMinor }) => ({ at, item, charge, currency, amountMinor }));
  return { buyers, repeat, repeatRate: rate(repeat, buyers), subscriptions };
}
