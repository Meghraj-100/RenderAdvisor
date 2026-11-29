# RenderAdvisor — Performance Benchmark

> Generated: 2026-11-29T07:16:07.872Z

## Machine

| Field | Value |
|---|---|
| Platform | win32 x64 |
| CPU | 13th Gen Intel(R) Core(TM) i7-13620H |
| RAM | 16GB |
| Node | v22.17.0 |

## Method

Each route file is timed individually with `performance.now()` bracketing three phases:
1. **Parse** — `astParser.parseRouteFile()` (Babel parse + AST traverse for exports/imports)
2. **Signal extraction** — `signalExtractor.extractSignals()` (regex + AST walk)
3. **Decision** — `decisionEngine.computeRecommendation()` (weighted scoring + override rules)

**Cold run**: first pass through all files in a repo (JIT not warmed).
**Warm run**: three additional passes averaged together.

Total files benchmarked: **19**

## Results (ms per route)

| Repo | Router | Files | Cold Median | Cold P95 | Cold Max | Warm Median | Cold Total |
|---|---|---|---|---|---|---|---|
| ixartz-boilerplate | app | 9 | 2.818 | 16.639 | 16.639 | 1.175 | 37.86 |
| with-typescript | pages | 4 | 0.536 | 2.06 | 2.06 | 0.429 | 4.1 |
| blog-starter | app | 2 | 0.716 | 1.535 | 1.535 | 0.51 | 2.25 |
| shadcn-next-template | app | 1 | 0.597 | 0.597 | 0.597 | 0.428 | 0.6 |
| vercel-platforms | app | 3 | 0.53 | 1.25 | 1.25 | 0.395 | 2.2 |

## Interpretation

- Median warm latency is the number most comparable to production use where the same process handles multiple analyses.
- Cold latency includes JIT compilation overhead and is relevant for serverless cold starts.
- P95 / max spike caused by: first-time Babel parse of large files, complex JSX trees.

## Notes

- Signal 5 (update frequency) returns a constant (5) in the current implementation; it adds zero compute time.
- The bottleneck is Babel parsing (`@babel/parser` + `@babel/traverse`), which is single-threaded.
