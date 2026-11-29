# RenderAdvisor — Evaluation Report

> Generated from `results/eval_before.json` and `results/eval_after.json` (source: `next build` route tables on 7 public Next.js repositories).

## 1. Dataset & Labeling (`evals/manifest.json`, `evals/labels.json`)

- **Repositories attempted:** 10 public open-source Next.js repositories pinned to 40-char commit SHAs.
- **Repositories built & labeled:** **7 / 10** (`ixartz-boilerplate`, `leerob-site`, `nextjs-portfolio-starter`, `with-typescript`, `blog-starter`, `shadcn-next-template`, `vercel-platforms`).
- **Repositories skipped (build failed):** `next-enterprise` (`npm install` failed), `nextjs-subscription-payments` (TypeScript type error), `app-dir-i18n-routing` (directory not found at pinned SHA).
- **Total routes in `evals/labels.json`:** **35** (`SSG`: 28, `SSR`: 7, `ISR`: 0).
- **Label source:** Objective `next build` route table output (`○`/`●` → `SSG`, `●` + ISR → `ISR`, `ƒ`/`λ` → `SSR`).
- **CSR caveat:** `next build` does not emit a `CSR` label (client-rendered pages appear as `○` static shells or `ƒ` dynamic routes). We do not invent `CSR` ground-truth labels.
- **JS/TS evaluable routes:** **16** across 5 JS/TS repositories (`leerob-site` and `nextjs-portfolio-starter` have 12 `.md`/`.mdx` routes excluded because `@babel/parser` only parses `.js/.jsx/.ts/.tsx`; `blog-starter` and `with-typescript` pre-rendered slug instances map 1-to-1 to their dynamic source templates).

## 2. Repository-Level Train/Test Split (`evals/split.json`)

Split **by repository** (no route leakage between dev and test):
- **Dev set (5 repos, 9 evaluated JS/TS routes):** `blog-starter`, `ixartz-boilerplate`, `leerob-site`, `nextjs-portfolio-starter`, `shadcn-next-template`
- **Held-out test set (2 repos, 7 evaluated JS/TS routes):** `vercel-platforms`, `with-typescript`

> **Statistical Caveat:** Both the dev set (`n=9`) and held-out test set (`n=7`) are small samples (`n=16` total). 95% bootstrap confidence intervals are wide (spanning 42–67 percentage points) and results are not statistically reliable for small effect sizes.

## 3. BEFORE vs. AFTER Results

### BEFORE (Unchanged Analyzer — `results/eval_before.json`)

| Split | n | Accuracy | 95% Bootstrap CI | Macro Precision | Macro Recall | Majority Baseline | Naive Baseline (`gSSP→SSR else SSG`) |
|---|---|---|---|---|---|---|---|
| Dev | 9 | **44.4%** (4/9) | [11.1%, 77.8%] | 57.1% | 50.0% | 55.6% (all=SSR) | 44.4% |
| Held-out Test | 7 | **71.4%** (5/7) | [28.6%, 100.0%] | 83.3% | 50.0% | 71.4% (all=SSG) | 71.4% |
| All | 16 | **56.3%** (9/16) | [31.3%, 81.3%] | 69.2% | 50.0% | 56.3% (all=SSG) | 56.3% |

### Changes Made (Tuned on Dev Set Only)

1. **Replaced Signal 5 (`updateFrequency`) constant stub (`5`)** in `lib/analyzer/signalExtractor.ts` with deterministic route/revalidation evidence (`9` for `force-dynamic`/`no-store`, scaled `4–8` for `revalidate`, `2` for `generateStaticParams`/`getStaticParams`, `7` for dynamic segments without static params, `3` default static).
2. **Dynamic App Router routes without `generateStaticParams`** in `lib/analyzer/signalExtractor.ts`: routes with `[...]`/`[param]` segments lacking `generateStaticParams`/`getStaticPaths`/`getStaticProps` and without `'use client'` now score `dataFreshnessScore >= 8` (cannot be pre-rendered statically at build time).
3. **Auth-gated Server Components & dynamic auth routes** in `lib/scorer/decisionEngine.ts`:
   - Rule 1 (`seoScore === 0`): non-interactive auth-gated Server Components (`hasAuthDependency && interactivityScore === 0 && currentStrategy !== 'CSR'`) recommend `SSR` rather than forcing `CSR`.
   - Rule 2 (`hasAuthDependency`): lowered SEO threshold from `>= 7` to `>= 5` so dynamic auth routes (`/sign-in/[[...sign-in]]` with `seoScore=6`) recommend `SSR` instead of falling through to `SSG`.

### AFTER (`results/eval_after.json`)

| Split | n | Accuracy | 95% Bootstrap CI | Macro Precision | Macro Recall | Majority Baseline | Naive Baseline (`gSSP→SSR else SSG`) |
|---|---|---|---|---|---|---|---|
| Dev | 9 | **77.8%** (7/9) | [55.6%, 100.0%] | 100.0% | 77.5% | 55.6% (all=SSR) | 44.4% |
| Held-out Test | 7 | **85.7%** (6/7) | [57.1%, 100.0%] | 100.0% | 75.0% | 71.4% (all=SSG) | 71.4% |
| All | 16 | **81.3%** (13/16) | [62.5%, 100.0%] | 100.0% | 80.2% | 56.3% (all=SSG) | 56.3% |

#### Confusion Matrix (Held-out Test, AFTER, n=7)
| Actual \ Predicted | SSG | SSR | ISR | CSR |
|---|---|---|---|---|
| **SSG** | 5 | 0 | 0 | 0 |
| **SSR** | 0 | 1 | 1 | 0 |
| **ISR** | 0 | 0 | 0 | 0 |
| **CSR** | 0 | 0 | 0 | 0 |

#### Remaining Misclassified Routes (AFTER)
1. `[dev] ixartz-boilerplate/[locale]/counter` (`actual=SSR → predicted=ISR`): `fresh=8 auth=false seo=6 interact=0` (dynamic `[locale]` segment without `generateStaticParams` scored `fresh=8`; weighted scorer favored `ISR` 6.5 over `SSR` 4.45).
2. `[dev] ixartz-boilerplate/[locale]` (`actual=SSG → predicted=ISR`): `fresh=8 auth=false seo=6 interact=0` (`[locale]` root page had `generateStaticParams` in layout rather than `page.tsx`, so `page.tsx` looked dynamic).
3. `[test] vercel-platforms/s/[subdomain]` (`actual=SSR → predicted=ISR`): `fresh=8 auth=false seo=6 interact=0` (same `fresh=8` weighted-scorer tiebreak favoring `ISR` over `SSR`).
