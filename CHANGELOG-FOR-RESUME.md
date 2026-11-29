# CHANGELOG-FOR-RESUME.md

Measured changes and numbers for RenderAdvisor, sourced strictly from `results/eval_before.json`, `results/eval_after.json`, `results/bench_2026-11-29T07-16-07.json`, and `vitest --coverage`.

---

## 1. Before / After Summary

| Metric | BEFORE | AFTER | Source |
|---|---|---|---|
| **Dataset (built repos / routes)** | 7 / 10 repos built, 35 routes (`SSG: 28, SSR: 7, ISR: 0`) | Same | `evals/labels.json` |
| **Evaluable JS/TS routes** | 16 routes (9 dev, 7 held-out test) | Same | `results/eval_before.json`, `results/eval_after.json` |
| **Dev Accuracy (n=9)** | 44.4% (CI95: [11.1%, 77.8%]) | **77.8%** (CI95: [55.6%, 100.0%]) | `eval_before.json` / `eval_after.json` |
| **Held-out Test Accuracy (n=7)** | 71.4% (CI95: [28.6%, 100.0%]) | **85.7%** (CI95: [57.1%, 100.0%]) | `eval_before.json` / `eval_after.json` |
| **Overall Accuracy (n=16)** | 56.3% (CI95: [31.3%, 81.3%]) | **81.3%** (CI95: [62.5%, 100.0%]) | `eval_before.json` / `eval_after.json` |
| **Held-out Macro Precision / Recall** | 83.3% / 50.0% | **100.0% / 75.0%** | `eval_before.json` / `eval_after.json` |
| **Test Set Baselines (n=7)** | Majority: 71.4%, Naive (`gSSP→SSR else SSG`): 71.4% | Same | `eval_after.json` |
| **Signal 5 (`updateFrequency`)** | Hardcoded stub returning `5` | Derived from static params / revalidation / dynamic segment evidence | `lib/analyzer/signalExtractor.ts` |
| **Timing (19 route files, 5 JS/TS repos)** | Cold avg-of-medians: 1.13 ms/route, Warm: 0.53 ms/route | Cold avg-of-medians: **1.04 ms/route**, Warm: **0.59 ms/route** | `results/bench_2026-11-29T07-13-49.json`, `bench_2026-11-29T07-16-07.json`, `PERF.md` |
| **Analyzer & Scorer Unit Tests** | 0 tests (only 3 Postgres-dependent auth tests) | **67 passing unit tests** (no DB required) | `npx vitest run lib/analyzer/__tests__ lib/scorer/__tests__` |
| **Test Coverage (`lib/analyzer` + `lib/scorer`)** | NOT MEASURED | **80.06% Stmts / 86.58% Branch / 90.9% Funcs / 80.06% Lines** | `vitest --coverage` (v8) |
| **Auth Integration Tests (`lib/auth/auth.test.ts`)** | NOT MEASURED (no Postgres running on port 5433) | NOT MEASURED (no Postgres running on port 5433) | `vitest run` |

---

## 2. What Was Changed

1. **`evals/manifest.json` & `scripts/build-labels.mjs`**: Pinned 10 public Next.js repositories by 40-char commit SHA, built 7 successfully with `next build`, and parsed route tables into `evals/labels.json`.
2. **`scripts/split.mjs` & `evals/split.json`**: Created a deterministic repo-level 60/40 dev/test split (5 dev repos, 2 held-out test repos).
3. **`scripts/eval.mjs`**: Evaluates the analyzer directly against `next build` labels with repo-level split, confusion matrix, per-class precision/recall, majority & naive baselines, and 2,000-resample bootstrap 95% CI.
4. **`scripts/bench.mjs` & `PERF.md`**: Measures cold and warm parse + signal + decision latency per route using `performance.now()`.
5. **`lib/analyzer/signalExtractor.ts` & `lib/scorer/decisionEngine.ts`**: Replaced the Signal 5 constant stub (`5`) with static/revalidation evidence, added dynamic-route-without-`generateStaticParams` detection, and fixed private Server Component & dynamic auth route overrides (tuned on dev set only).
6. **`lib/analyzer/__tests__/signalExtractor.test.ts` & `lib/scorer/__tests__/decisionEngine.test.ts`**: Added 67 unit tests runnable without Postgres.

---

## 3. Weak or Unfinished Items (Be Honest About These)

- **Small sample size (`n=16` JS/TS routes, `n=7` held-out test):** 95% bootstrap CIs are wide (`[57.1%, 100.0%]` on test); only 2 classes (`SSG` and `SSR`) appeared in the built ground-truth routes (`ISR: 0`, `CSR: 0`).
- **No `CSR` ground-truth labels:** `next build` does not label client-side rendered routes as `CSR` (they build as `○` static shells or `ƒ` dynamic routes).
- **12 `.md`/`.mdx` routes excluded from evaluation:** `leerob-site` and `nextjs-portfolio-starter` use `.md`/`.mdx` pages, which `@babel/parser` does not parse.
- **`fileScanner.ts` has 0% test coverage** (its helper `deriveRoutePath` is duplicated in `githubFetcher.ts` / `zipExtractor.ts`).
- **Auth tests (`lib/auth/auth.test.ts`) still require a running Postgres instance** on port 5433 (`NOT MEASURED` in this run).
