export type TrendRange = "7d" | "30d";
export type TrendSearch = Promise<{ period?: string | string[] }>;

/** The compact Owner dashboard offers two calendar windows. */
export async function readTrendRange(searchParams?: TrendSearch): Promise<TrendRange> {
  return (await searchParams)?.period === "7d" ? "7d" : "30d";
}

export function ownerTrendHref(route: string, range: TrendRange): string {
  return range === "7d" ? `${route}?period=7d` : route;
}
