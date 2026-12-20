import Link from "next/link";
import type { ReactNode } from "react";
import { ordered, trackIds, trackName } from "@/lib/campaigns";
import { MAINTAINED_BY, REPO, SITE_NAME, UPSTREAM_REPO } from "@/lib/site";

/** The mark: three answer ovals, the middle one filled in. */
export function Mark() {
  return (
    <svg width="34" height="16" viewBox="0 0 34 16" aria-hidden="true">
      <ellipse cx="5.5" cy="8" rx="4.2" ry="6.2" fill="none" stroke="var(--form)" strokeWidth="1.6" />
      <ellipse cx="17" cy="8" rx="5" ry="7" fill="var(--ink)" />
      <ellipse cx="28.5" cy="8" rx="4.2" ry="6.2" fill="none" stroke="var(--form)" strokeWidth="1.6" />
    </svg>
  );
}

const NAV = [
  { href: "/results", label: "Results" },
  { href: "/providers", label: "Providers" },
  { href: "/methodology", label: "Methodology" },
  { href: "/updates", label: "Changelog" },
  { href: "/faq", label: "FAQ" },
] as const;

export function Header() {
  return (
    <header className="masthead">
      <a className="skip" href="#main">
        Skip to the page
      </a>
      <Link href="/" className="wordmark">
        <Mark />
        {SITE_NAME}
      </Link>
      <nav aria-label="Main" className="masthead-nav">
        {NAV.map((n) => (
          <Link key={n.href} href={n.href}>
            {n.label}
          </Link>
        ))}
        <a href={REPO}>GitHub</a>
      </nav>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="colophon">
      <p className="colophon-line">{MAINTAINED_BY}</p>
      <div className="colophon-links">
        <nav aria-label="Tracks">
          {trackIds.map((id) => (
            <Link key={id} href={`/${id}`}>
              {trackName(id)}
            </Link>
          ))}
        </nav>
        <nav aria-label="Campaigns and project">
          {ordered.map((c) => (
            <Link key={c.id} href={`/${c.id}`}>
              Campaign {c.name}
            </Link>
          ))}
          <a href="/llms.txt">llms.txt</a>
          <a href={REPO}>Repository</a>
          <a href={`${REPO}/blob/main/CONTRIBUTING.md`}>Contributing</a>
        </nav>
      </div>
      <p className="colophon-credit">
        Forked from <a href={UPSTREAM_REPO}>scraping-bench</a> by OpenCore. Tasks, grader, harness and result rows are MIT licensed.
      </p>
    </footer>
  );
}

/**
 * The home page's footer: one line with who maintains the bench and where to dispute a score. The full footer, with
 * how the bench is run and every track and campaign, closes every other page.
 */
export function HomeFooter() {
  return (
    <footer className="home-foot">
      <p>Maintained by Spider, which is also measured here.</p>
      <nav aria-label="Disputes">
        <Link href="/faq#wrong-key">Dispute a score</Link>
      </nav>
    </footer>
  );
}

/** A section with its heading, spaced the same everywhere. */
export function Section({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="section">
      <h2 id={`${id}-title`}>{title}</h2>
      {children}
    </section>
  );
}
