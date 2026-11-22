import Link from "next/link";
import type { Dictionary } from "@/lib/i18n";
import { CONTACT_HREF, LEGAL } from "@/lib/legal";
import { REFERRAL_PATH, REFUND_PATH, ROADMAP_PATH, TRUST_PATH } from "@/lib/public-paths";
import { SOLUTION_IDS, solutionHref } from "@/lib/solutions";
import { Wordmark } from "@/components/site/Wordmark";
import { devFor } from "@/lib/i18n/dev";
import { devPagesEnabled } from "@/lib/dev-pages";
import { ViewModeControl } from "@/components/view-mode/ViewModeToggle";
import { SocialIcons } from "@/components/site/SocialIcons";
import { creditLine, LICENCE, MEDIA } from "@/lib/site/media";
import { stockInUse } from "@/components/site/stock-in-use";
import { showcaseItems } from "@/components/site/ShowcaseGallery";
import { DEFAULT_LOCALE, LOCALES, dictionaries } from "@/lib/i18n";
import { localeHref } from "@/lib/i18n/locale-path";

const GOOGLE_PERMISSIONS = "https://myaccount.google.com/permissions";

type FooterLink = { href: string; label: string; external?: boolean };

/**
 * The public pages' footer: Product, Solutions, Company and Legal columns.
 * Every link resolves — section anchors point at sections the homepage always
 * renders. Pricing, Privacy, Terms, Refunds and Contact are always there: Contact opens
 * the operator-details card on the Terms (the address is printed there, and beside
 * the wordmark here when one is set). Google's verification checks that the homepage links the
 * Privacy Policy; Paddle's that pricing is one click away.
 *
 * The brand block ends with the Telegram and Instagram icon links (lib/site/social.ts).
 * /login keeps the compact LegalFooter; this one is for the marketing frame.
 */
export function PublicFooter({ t }: { t: Dictionary }) {
  const f = t.site.footer;
  const stock = stockInUse();
  const dev = devFor(t);
  const contact: FooterLink = { href: CONTACT_HREF, label: f.contact };
  const pages = t.site.solutions.pages;
  // The page's language is the dictionary it was handed (as PublicShell reads it): a Russian page's footer links stay in
  // Russian at their /ru URLs. localeHref leaves English, external links and pages without a language URL alone.
  const locale = LOCALES.find((l) => dictionaries[l.code] === t)?.code ?? DEFAULT_LOCALE;
  const columns: { title: string; links: FooterLink[] }[] = [
    {
      title: f.product,
      links: [
        { href: "/#how", label: f.how },
        { href: "/studio", label: f.studio },
        { href: "/pricing", label: f.pricing },
        { href: "/#faq", label: f.faq },
        // What is coming (app/roadmap). Footer only: the header bar holds five links so a phone's bar stays one row.
        { href: ROADMAP_PATH, label: t.site.roadmap.footer },
      ],
    },
    {
      title: f.solutions,
      links: SOLUTION_IDS.map((id) => ({ href: solutionHref(id), label: pages.find((p) => p.id === id)?.nav ?? id })),
    },
    {
      // CLI and Skills are linked only while their flag is on (lib/dev-pages.ts).
      title: dev.nav.label,
      links: [
        { href: "/docs/api", label: f.api },
        { href: "/mcp", label: dev.nav.mcp },
        ...(devPagesEnabled()
          ? [
              { href: "/docs/cli", label: dev.nav.cli },
              { href: "/docs/skills", label: dev.nav.skills },
            ]
          : []),
      ],
    },
    {
      title: f.company,
      links: [
        contact,
        // The referral programme's full terms (migration 0165). Always linked: the page says itself whether it is open.
        { href: REFERRAL_PATH, label: t.referral.footer },
        // What Nightshift may do with a channel, keys and money, and how to report a problem (app/trust).
        { href: TRUST_PATH, label: t.site.trust.footer },
        { href: "/login", label: f.signIn },
        { href: "/#google-data", label: f.googleData },
        { href: GOOGLE_PERMISSIONS, label: f.googleAccess, external: true },
      ],
    },
    {
      title: f.legal,
      links: [
        { href: "/privacy", label: t.legal.privacy },
        { href: "/terms", label: t.legal.terms },
        // Paddle's seller verification asks for a Refund Policy page of its own, beside the Terms and the Privacy Policy.
        { href: REFUND_PATH, label: t.legal.refund },
        // The "Cookies and local storage" section of the Privacy Policy (id "cookies"): what the site stores, and that nothing is a tracker.
        { href: "/privacy#cookies", label: f.cookies },
      ],
    },
  ];

  return (
    <footer className="st-footer">
      <div className="st-wrap st-footer-grid">
        <div className="flex flex-col gap-3">
          <Link href={localeHref(locale, "/")} className="st-brand self-start" aria-label={t.brand.name}>
            <Wordmark />
          </Link>
          <p className="st-small max-w-[30ch]">{f.note}</p>
          {LEGAL.contactEmail && (
            <a href={`mailto:${LEGAL.contactEmail}`} className="st-link self-start text-sm">
              {LEGAL.contactEmail}
            </a>
          )}
          <SocialIcons t={t} />
        </div>
        <div className="st-footer-cols">
          {columns.map((col) => (
            <nav key={col.title} aria-label={col.title}>
              <h2>{col.title}</h2>
              {col.links.map((l) =>
                l.external ? (
                  <a key={l.href} href={l.href} {...(l.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
                    {l.label}
                  </a>
                ) : (
                  <Link key={l.href} href={localeHref(locale, l.href)}>
                    {l.label}
                  </Link>
                ),
              )}
            </nav>
          ))}
        </div>
      </div>
      <div className="st-wrap">
        {/* The stock pictures the public pages still show (components/site/stock-in-use.ts), each credited from lib/site/media.ts; none once our samples replaced them all. */}
        <details className="st-credits">
          <summary>{t.site.credits.title}</summary>
          <p>{stock.length > 0 ? t.site.credits.lead : t.site.credits.leadNoStock}</p>
          {/* Only while a model sample is on the site (lib/site/showcase.json): it names no model, each sample names its own. */}
          {stock.length > 0 && showcaseItems().length > 0 && <p>{t.site.credits.generated}</p>}
          {stock.length > 0 && (
            <>
              <ul>
                {stock.map((id) => (
                  <li key={id}>
                    <a href={MEDIA[id].sourceUrl} target="_blank" rel="noopener noreferrer">
                      {creditLine(id, t.site.samples.credit)}
                    </a>
                  </li>
                ))}
              </ul>
              <p>
                <a href={LICENCE.url} target="_blank" rel="noopener noreferrer">
                  {t.site.credits.licence}
                </a>
              </p>
            </>
          )}
        </details>
        <div className="st-footer-base">
          <span>{LEGAL.legalName ? `© ${LEGAL.legalName}` : t.brand.name}</span>
          <span>{t.legal.tagline}</span>
          <ViewModeControl variant="link" labels={t.common} />
        </div>
      </div>
    </footer>
  );
}
