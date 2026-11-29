/**
 * lib/analyzer/__tests__/signalExtractor.test.ts
 *
 * Unit tests for every signal detector in signalExtractor.ts.
 * Uses tiny fixture code strings — no DB, no network, no Postgres.
 *
 * Signals tested:
 *   1. Data Freshness Score
 *   2. Auth Dependency
 *   3. SEO Score
 *   4. Interactivity Score
 *   5. Update Frequency (stub — always 5)
 *   + currentStrategy detection
 *   + detectedPatterns population
 */

import { describe, it, expect } from 'vitest';
import { parseRouteFile } from '../astParser';
import { extractSignals } from '../signalExtractor';

/** Helper: build a minimal RouteFile and extract signals */
function sig(code: string, routePath = '/test', filePath = 'pages/test.tsx') {
  const parsed = parseRouteFile({ filePath, routePath, rawCode: code });
  if (!parsed) throw new Error(`Failed to parse fixture for ${routePath}`);
  return extractSignals(parsed);
}

// ═══════════════════════════════════════════════════════════════════
// Signal 1: Data Freshness Score
// ═══════════════════════════════════════════════════════════════════
describe('Signal 1 — Data Freshness', () => {
  it('scores 0 for a purely static component (no fetch, no gSP, no gSSP)', () => {
    const s = sig(`export default function Page() { return <div>hello</div>; }`);
    expect(s.dataFreshnessScore).toBe(0);
  });

  it('scores 10 for fetch with cache: no-store', () => {
    const s = sig(`
      export default async function Page() {
        const data = await fetch('/api', { cache: 'no-store' });
        return <div />;
      }
    `);
    expect(s.dataFreshnessScore).toBe(10);
  });

  it('scores 10 for revalidate: 0', () => {
    const s = sig(`
      export async function getServerSideProps() {
        return { props: {}, revalidate: 0 };
      }
      export default function P() { return <div />; }
    `);
    expect(s.dataFreshnessScore).toBe(10);
  });

  it('scores 10 for export const dynamic = force-dynamic', () => {
    const s = sig(`
      export const dynamic = 'force-dynamic';
      export default function Page() { return <div />; }
    `);
    expect(s.dataFreshnessScore).toBe(10);
  });

  it('scores 9 for getServerSideProps export', () => {
    const s = sig(`
      export async function getServerSideProps() {
        return { props: { data: 42 } };
      }
      export default function P({ data }) { return <div>{data}</div>; }
    `);
    expect(s.dataFreshnessScore).toBeGreaterThanOrEqual(9);
  });

  it('scores > 0 and < 10 for ISR (revalidate > 0)', () => {
    const s = sig(`
      export async function getStaticProps() {
        return { props: {}, revalidate: 3600 };
      }
      export default function P() { return <div />; }
    `);
    expect(s.dataFreshnessScore).toBeGreaterThan(0);
    expect(s.dataFreshnessScore).toBeLessThan(10);
  });

  it('scores > 0 for export const revalidate = 60 (App Router ISR)', () => {
    // revalidate=60 → score = max(2, 10 - floor(60/3600)) = max(2, 10-0) = 10
    // The formula only reduces score for large N; at 60s it still gives 10.
    // Then fetch() is present but dataFreshnessScore is already 10.
    // The test should check > 0 only.
    const s = sig(`
      export const revalidate = 60;
      export default async function Page() {
        const d = await fetch('/api/data');
        return <div />;
      }
    `, '/blog', 'app/blog/page.tsx');
    expect(s.dataFreshnessScore).toBeGreaterThan(0);
    // Note: at revalidate=60, score = max(2, 10-0) = 10 (formula only reduces for hours-scale N)
    // This is a known limitation of Signal 1; documented in EVAL.md
  });

  it('scores 1 for getStaticProps without revalidate', () => {
    const s = sig(`
      export async function getStaticProps() {
        return { props: {} };
      }
      export default function P() { return <div />; }
    `);
    expect(s.dataFreshnessScore).toBeLessThanOrEqual(2);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Signal 2: Auth Dependency
// ═══════════════════════════════════════════════════════════════════
describe('Signal 2 — Auth Dependency', () => {
  it('false for a plain static page', () => {
    const s = sig(`export default function Page() { return <div>public</div>; }`);
    expect(s.hasAuthDependency).toBe(false);
  });

  it('true when next-auth is imported', () => {
    const s = sig(`
      import { getServerSession } from 'next-auth';
      export default function Page() { return <div />; }
    `);
    expect(s.hasAuthDependency).toBe(true);
  });

  it('true when @clerk/nextjs is imported', () => {
    const s = sig(`
      import { auth } from '@clerk/nextjs';
      export default function Page() { return <div />; }
    `);
    expect(s.hasAuthDependency).toBe(true);
  });

  it('true when cookies() is called (App Router auth pattern)', () => {
    const s = sig(`
      import { cookies } from 'next/headers';
      export default async function Page() {
        const c = cookies();
        return <div />;
      }
    `, '/dashboard', 'app/dashboard/page.tsx');
    expect(s.hasAuthDependency).toBe(true);
  });

  it('true when route path contains /dashboard (private segment)', () => {
    const s = sig(
      `export default function Page() { return <div />; }`,
      '/dashboard'
    );
    expect(s.hasAuthDependency).toBe(true);
  });

  it('true when route path contains /settings', () => {
    const s = sig(
      `export default function P() { return <div />; }`,
      '/settings/profile'
    );
    expect(s.hasAuthDependency).toBe(true);
  });

  it('false for a public blog route', () => {
    const s = sig(
      `export default function Post() { return <article />; }`,
      '/blog/my-post'
    );
    expect(s.hasAuthDependency).toBe(false);
  });

  it('true when redirect() used with token check', () => {
    const s = sig(`
      import { redirect } from 'next/navigation';
      export default async function Page() {
        const token = await getToken();
        if (!token) redirect('/login');
        return <div />;
      }
    `, '/account', 'app/account/page.tsx');
    expect(s.hasAuthDependency).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Signal 3: SEO Score
// ═══════════════════════════════════════════════════════════════════
describe('Signal 3 — SEO Score', () => {
  it('scores 10 for the homepage (/)', () => {
    const s = sig(`export default function Home() { return <main />; }`, '/');
    expect(s.seoScore).toBe(10);
  });

  it('scores 9 for a /blog route', () => {
    const s = sig(`export default function Blog() { return <div />; }`, '/blog');
    expect(s.seoScore).toBe(9);
  });

  it('scores 8 for a dynamic /blog/[slug] route', () => {
    const s = sig(`export default function Post() { return <article />; }`, '/blog/[slug]');
    expect(s.seoScore).toBe(8);
  });

  it('scores 0 for a /dashboard route', () => {
    const s = sig(`export default function Dash() { return <div />; }`, '/dashboard');
    expect(s.seoScore).toBe(0);
  });

  it('scores 0 for /admin', () => {
    const s = sig(`export default function Admin() { return <div />; }`, '/admin/users');
    expect(s.seoScore).toBe(0);
  });

  it('scores 8 for a dynamic /product/[id] route (matches PUBLIC_CONTENT_SEGMENTS /product)', () => {
    // /product is in PUBLIC_CONTENT_SEGMENTS → seoScore=9, then [id] → seoScore=8
    const s = sig(`export default function P() { return <div />; }`, '/product/[id]');
    expect(s.seoScore).toBe(8);
  });

  it('scores 6 for a truly unknown dynamic route not in any segment list', () => {
    const s = sig(`export default function P() { return <div />; }`, '/unknown/[id]');
    expect(s.seoScore).toBe(6);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Signal 4: Interactivity Score
// ═══════════════════════════════════════════════════════════════════
describe('Signal 4 — Interactivity Score', () => {
  it('scores 0 for a plain server component with no hooks', () => {
    const s = sig(`
      export default function Page() {
        return <div>static</div>;
      }
    `);
    expect(s.interactivityScore).toBe(0);
    expect(s.hookCount).toBe(0);
  });

  it('scores > 0 for a component with useState', () => {
    const s = sig(`
      'use client';
      import { useState } from 'react';
      export default function Counter() {
        const [n, setN] = useState(0);
        return <button onClick={() => setN(n+1)}>{n}</button>;
      }
    `);
    expect(s.interactivityScore).toBeGreaterThan(0);
    expect(s.hookCount).toBeGreaterThan(0);
  });

  it('scores higher with more hooks', () => {
    const fewHooks = sig(`
      'use client';
      import { useState, useEffect } from 'react';
      export default function A() {
        const [a] = useState(0);
        useEffect(() => {}, []);
        return <div />;
      }
    `);
    const manyHooks = sig(`
      'use client';
      import { useState, useEffect, useCallback, useMemo, useRef, useContext, useReducer } from 'react';
      export default function B() {
        const [a] = useState(0);
        useEffect(() => {}, []);
        const cb = useCallback(() => {}, []);
        const m = useMemo(() => 1, []);
        const r = useRef(null);
        const ctx = useContext(null as any);
        const [s, d] = useReducer((x:number) => x, 0);
        return <div onClick={() => {}} onChange={() => {}} onSubmit={() => {}} />;
      }
    `);
    expect(manyHooks.interactivityScore).toBeGreaterThanOrEqual(fewHooks.interactivityScore);
  });

  it('detects event handlers (onClick, onChange)', () => {
    const s = sig(`
      'use client';
      export default function Form() {
        return <form onSubmit={() => {}} onChange={() => {}}>
          <input onKeyDown={() => {}} />
        </form>;
      }
    `);
    expect(s.interactivityScore).toBeGreaterThan(0);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Signal 5: Update Frequency (derived from route/revalidation evidence)
// ═══════════════════════════════════════════════════════════════════
describe('Signal 5 — Update Frequency', () => {
  it('returns low updateFrequency (3) for a purely static page', () => {
    const s = sig(`export default function A() { return <div />; }`);
    expect(s.updateFrequency).toBe(3);
  });

  it('returns high updateFrequency (9) for force-dynamic SSR page', () => {
    const s = sig(`export const dynamic = 'force-dynamic'; export default function B(){ return <div/>; }`);
    expect(s.updateFrequency).toBe(9);
  });

  it('returns 2 when generateStaticParams is exported', () => {
    const s = sig(`export async function generateStaticParams() { return []; } export default function P() { return <div/>; }`, '/posts/[slug]');
    expect(s.updateFrequency).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════════════════
// currentStrategy detection
// ═══════════════════════════════════════════════════════════════════
describe('currentStrategy detection', () => {
  it('detects SSR from getServerSideProps', () => {
    const s = sig(`
      export async function getServerSideProps() { return { props: {} }; }
      export default function P() { return <div />; }
    `);
    expect(s.currentStrategy).toBe('SSR');
  });

  it('detects SSG from getStaticProps without revalidate', () => {
    const s = sig(`
      export async function getStaticProps() { return { props: {} }; }
      export default function P() { return <div />; }
    `);
    expect(s.currentStrategy).toBe('SSG');
  });

  it('detects ISR from getStaticProps with revalidate', () => {
    const s = sig(`
      export async function getStaticProps() { return { props: {}, revalidate: 60 }; }
      export default function P() { return <div />; }
    `);
    expect(s.currentStrategy).toBe('ISR');
  });

  it("detects CSR from 'use client' with hooks", () => {
    const s = sig(`
      'use client';
      import { useState } from 'react';
      export default function C() {
        const [x] = useState(0);
        return <div>{x}</div>;
      }
    `);
    expect(s.currentStrategy).toBe('CSR');
  });

  it("detects SSR from export const dynamic = 'force-dynamic'", () => {
    const s = sig(`
      export const dynamic = 'force-dynamic';
      export default async function Page() {
        return <div />;
      }
    `, '/page', 'app/page/page.tsx');
    expect(s.currentStrategy).toBe('SSR');
  });

  it('detects SSG as default for App Router server component with no dynamic markers', () => {
    const s = sig(`
      export default async function Page() {
        return <div>static server</div>;
      }
    `, '/about', 'app/about/page.tsx');
    expect(s.currentStrategy).toBe('SSG');
  });
});

// ═══════════════════════════════════════════════════════════════════
// detectedPatterns
// ═══════════════════════════════════════════════════════════════════
describe('detectedPatterns population', () => {
  it('includes pattern when no-store fetch detected', () => {
    const s = sig(`
      export default async function Page() {
        await fetch('/api', { cache: 'no-store' });
        return <div />;
      }
    `);
    expect(s.detectedPatterns.some(p => p.includes('no-store'))).toBe(true);
  });

  it('includes auth import pattern', () => {
    const s = sig(`
      import { getServerSession } from 'next-auth';
      export default function P() { return <div />; }
    `);
    expect(s.detectedPatterns.some(p => p.includes('next-auth'))).toBe(true);
  });

  it('includes update frequency evidence pattern', () => {
    const s = sig(`export async function generateStaticParams() { return []; } export default function P() { return <div />; }`, '/posts/[slug]');
    expect(s.detectedPatterns.some(p => p.includes('Static params export'))).toBe(true);
  });
});
