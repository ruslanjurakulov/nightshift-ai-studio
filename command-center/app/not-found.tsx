import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PublicShell } from "@/components/legal/PublicShell";
import { SessionSwap } from "@/components/legal/SessionSwap";
import { PageHeader } from "@/components/PageHeader";
import { AppSkin } from "@/components/shell/AppSkin";
import { APP_HOME } from "@/lib/session-hint";
import { getDictionary } from "@/lib/i18n/server";
import { formatTimecode } from "@/components/ui/Timecode";
import { localeHref } from "@/lib/i18n/locale-path";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: `${t.site.notFound.meta} · ${t.brand.name}`, description: t.site.notFound.body, robots: { index: false } };
}

/** 404, read as the monitor's frame counter: 00:00:04:04 at 25 fps. */
const NOT_FOUND_TC = formatTimecode(4 + 4 / 25, "frames", { fps: 25 });

/**
 * Any URL that matches no route: the monitor has lost its signal. The test
 * card and the frame counter (00:00:04:04 — the status code, set as timecode)
 * are the picture for guests. The session hint offers the app's recovery
 * action, with the same outcome for any unavailable address.
 */
export default async function NotFound() {
  const { t, locale } = await getDictionary();
  const n = t.site.notFound;
  // A /ru/… URL that is not a page answers this 404 in Russian (lib/locale-routing.ts); its ways out stay in Russian too.
  const href = (path: string) => localeHref(locale, path);
  const publicView = (
    <PublicShell t={t}>
      <section aria-labelledby="nf-title" className="st-wrap st-slate">
        <div>
          <p className="st-kicker flex items-center gap-3">
            <span aria-hidden className="ns-lamp" data-tone="fail" />
            {n.code} · 404
          </p>
          <h1 id="nf-title" className="st-h1-page mt-6">
            {n.title}
          </h1>
          <p className="st-lead mt-6">{n.body}</p>
          <div className="st-hero-actions">
            <Link href={href("/")} className="st-key">
              {n.home}
              <ArrowRight aria-hidden />
            </Link>
            <Link href={href("/pricing")} className="st-link">
              {n.pricing}
            </Link>
          </div>
          {/* Somewhere to go from a dead end: the pages a visitor most often wanted, with the header's own words. */}
          <nav aria-label={n.more} className="st-hero-actions" style={{ marginTop: 8 }}>
            <Link href={href("/studio")} className="st-link">
              {t.site.nav.studio}
            </Link>
            <Link href={href("/solutions")} className="st-link">
              {t.site.nav.solutions}
            </Link>
            {/* Signed in, the way on is the app, not a sign-in form (components/legal/SessionSwap). */}
            <SessionSwap
              signedOut={
                <Link href="/login" className="st-link">
                  {t.site.nav.signIn}
                </Link>
              }
              signedIn={
                <a href={APP_HOME} className="st-link">
                  {t.site.nav.openApp}
                </a>
              }
            />
          </nav>
        </div>
        <div className="st-slate-screen" aria-hidden>
          <div className="st-bars">
            {Array.from({ length: 7 }, (_, i) => (
              <span key={i} />
            ))}
          </div>
          <div className="st-bars-low">
            <span />
            <span />
          </div>
          <span className="st-slate-tc st-num">{NOT_FOUND_TC}</span>
        </div>
      </section>
    </PublicShell>
  );
  return (
    <SessionSwap
      signedOut={publicView}
      signedIn={
        <main id="main" tabIndex={-1} className="grid min-h-dvh place-items-center p-4 sm:p-8">
          <AppSkin restoreTheme />
          <section className="panel w-full max-w-xl min-w-0 p-4 [overflow-wrap:anywhere] sm:p-8">
            <PageHeader icon="errors" title={n.privateTitle} subtitle={n.body} />
            <a href={APP_HOME} className="btn-primary mt-6 min-h-11 w-fit max-w-full px-[clamp(12px,4vw,20px)]! text-balance no-underline">
              {t.ux.errorHome}
            </a>
          </section>
        </main>
      }
    />
  );
}
