#!/usr/bin/env node
/**
 * scripts/bench.mjs
 *
 * Measures analyzer performance using performance.now():
 *   - parse time per file (astParser.parseRouteFile)
 *   - analysis time per route (signalExtractor + decisionEngine)
 *   - total time per repo (file read + parse + analyze)
 *
 * Reports: median, P95, max, file count, route count, cold vs warm run.
 * Saves raw timings to results/bench_<timestamp>.json and writes PERF.md.
 *
 * Run with: node --import tsx/esm scripts/bench.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { performance } from 'perf_hooks';
import os from 'os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let parseRouteFile, extractSignals, computeRecommendation;

async function loadAnalyzer() {
  const astMod = await import('../lib/analyzer/astParser.ts');
  const sigMod = await import('../lib/analyzer/signalExtractor.ts');
  const decMod = await import('../lib/scorer/decisionEngine.ts');
  parseRouteFile        = astMod.parseRouteFile;
  extractSignals        = sigMod.extractSignals;
  computeRecommendation = decMod.computeRecommendation;
}

function percentile(sorted, p) {
  const idx = Math.ceil(sorted.length * p / 100) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}

function stats(arr) {
  if (arr.length === 0) return { n: 0, median: null, p95: null, max: null, mean: null };
  const sorted = [...arr].sort((a, b) => a - b);
  const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
  return {
    n:      arr.length,
    mean:   +mean.toFixed(3),
    median: +percentile(sorted, 50).toFixed(3),
    p95:    +percentile(sorted, 95).toFixed(3),
    max:    +sorted[sorted.length - 1].toFixed(3),
    min:    +sorted[0].toFixed(3),
  };
}

function collectFiles(cloneDir, subdir, router) {
  const projectDir = path.join(cloneDir, subdir);
  const files = [];
  const EXCLUDED = new Set([
    '_app.tsx', '_app.ts', '_app.jsx', '_app.js',
    '_document.tsx', '_document.ts', '_document.jsx', '_document.js',
    'layout.tsx', 'layout.ts', 'layout.jsx', 'layout.js',
    'error.tsx', 'error.ts',
    'loading.tsx', 'loading.ts',
    'not-found.tsx', 'not-found.ts',
  ]);
  const EXTS = new Set(['.tsx', '.ts', '.jsx', '.js']);

  function walk(dir, rel = '') {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === 'api') continue;
        walk(full, relPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        if (!EXTS.has(ext) || EXCLUDED.has(entry.name)) continue;
        if (router === 'app') {
          const base = path.basename(entry.name, ext);
          if (base !== 'page' && base !== 'route') continue;
        }
        const rawCode = fs.readFileSync(full, 'utf8');
        const routePath = (() => {
          let r = relPath.replace(/\.(tsx|ts|jsx|js)$/, '');
          r = r.replace(/\/page$/, '');
          if (r === 'page') r = '';
          r = r.replace(/\/index$/, '');
          if (r === 'index') r = '';
          return '/' + r;
        })();
        files.push({ filePath: relPath, routePath, rawCode });
      }
    }
  }

  const routeDirs = router === 'app'
    ? [path.join(projectDir, 'app'), path.join(projectDir, 'src', 'app')]
    : [path.join(projectDir, 'pages'), path.join(projectDir, 'src', 'pages')];

  for (const d of routeDirs) walk(d);
  return files;
}

async function benchRepo(repoData) {
  const { repo_id, repo_subdir, router } = repoData;
  const cloneDir = path.join(ROOT, 'evals', '_clones', repo_id);

  if (!fs.existsSync(cloneDir)) {
    return { repo_id, skipped: true, reason: 'clone directory not found' };
  }

  const files = collectFiles(cloneDir, repo_subdir, router);
  if (files.length === 0) {
    return { repo_id, skipped: true, reason: 'no route files found' };
  }

  const parseTimes   = [];
  const signalTimes  = [];
  const decisionTimes = [];
  const totalTimes   = [];

  // Cold run (single pass, JIT not warmed up)
  const coldStart = performance.now();
  for (const f of files) {
    const t0 = performance.now();
    const parsed = parseRouteFile(f);
    const t1 = performance.now();
    if (!parsed) continue;
    const signals = extractSignals(parsed);
    const t2 = performance.now();
    computeRecommendation(signals);
    const t3 = performance.now();

    parseTimes.push(t1 - t0);
    signalTimes.push(t2 - t1);
    decisionTimes.push(t3 - t2);
    totalTimes.push(t3 - t0);
  }
  const coldTotal = performance.now() - coldStart;

  // Warm run (3 more passes; take average)
  const warmTimesArr = [];
  for (let pass = 0; pass < 3; pass++) {
    const warmStart = performance.now();
    for (const f of files) {
      const t0 = performance.now();
      const parsed = parseRouteFile(f);
      if (!parsed) continue;
      const signals = extractSignals(parsed);
      computeRecommendation(signals);
      warmTimesArr.push(performance.now() - t0);
    }
    // (we don't store per-stage for warm; just total)
  }

  return {
    repo_id,
    router,
    file_count:   files.length,
    cold_total_ms: +coldTotal.toFixed(2),
    cold_per_route: stats(totalTimes),
    parse_per_file: stats(parseTimes),
    signal_per_route: stats(signalTimes),
    decision_per_route: stats(decisionTimes),
    warm_per_route: stats(warmTimesArr),
  };
}

async function main() {
  await loadAnalyzer();

  const labelsPath = path.join(ROOT, 'evals', 'labels.json');
  if (!fs.existsSync(labelsPath)) {
    console.error('evals/labels.json not found — run build-labels.mjs first.');
    process.exit(1);
  }
  const labels = JSON.parse(fs.readFileSync(labelsPath, 'utf8'));

  const machine = {
    platform:   os.platform(),
    arch:       os.arch(),
    cpus:       os.cpus()[0]?.model || 'unknown',
    node:       process.version,
    total_ram:  `${Math.round(os.totalmem() / 1024 / 1024 / 1024)}GB`,
  };

  console.log('Machine:', JSON.stringify(machine));
  console.log('');

  const repoResults = [];
  for (const repo of labels.repos) {
    console.log(`Benchmarking ${repo.repo_id}…`);
    const r = await benchRepo(repo);
    repoResults.push(r);
    if (!r.skipped) {
      console.log(`  files=${r.file_count}  cold_total=${r.cold_total_ms}ms`);
      console.log(`  cold per-route: median=${r.cold_per_route.median}ms  p95=${r.cold_per_route.p95}ms  max=${r.cold_per_route.max}ms`);
      console.log(`  warm per-route: median=${r.warm_per_route.median}ms  p95=${r.warm_per_route.p95}ms`);
    } else {
      console.log(`  SKIPPED: ${r.reason}`);
    }
  }

  // Global across all repos
  const allColdTimes  = repoResults.filter(r => !r.skipped).flatMap(r => {
    // reconstruct from stats — we don't have individual times. Report per-repo medians.
    return [r.cold_per_route.median].filter(Boolean);
  });
  const allWarmTimes  = repoResults.filter(r => !r.skipped).flatMap(r => {
    return [r.warm_per_route.median].filter(Boolean);
  });

  const allFiles  = repoResults.filter(r => !r.skipped).reduce((s, r) => s + r.file_count, 0);

  console.log('\n── GLOBAL SUMMARY ──');
  console.log(`  Total files benchmarked: ${allFiles}`);
  console.log(`  Median cold per-route: ${allColdTimes.length ? (allColdTimes.reduce((a,b)=>a+b,0)/allColdTimes.length).toFixed(2) : 'N/A'} ms (avg of repo medians)`);
  console.log(`  Median warm per-route: ${allWarmTimes.length ? (allWarmTimes.reduce((a,b)=>a+b,0)/allWarmTimes.length).toFixed(2) : 'N/A'} ms (avg of repo medians)`);

  // ── Write results ─────────────────────────────────────────────────────────
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const resultsDir = path.join(ROOT, 'results');
  fs.mkdirSync(resultsDir, { recursive: true });

  const output = {
    generated_at: new Date().toISOString(),
    machine,
    total_files: allFiles,
    repos: repoResults,
  };

  const outPath    = path.join(resultsDir, `bench_${ts}.json`);
  const latestPath = path.join(resultsDir, 'bench_latest.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  try { fs.writeFileSync(latestPath, JSON.stringify(output, null, 2)); } catch {}

  // ── Write PERF.md ─────────────────────────────────────────────────────────
  const perfMd = generatePerfMd(output);
  fs.writeFileSync(path.join(ROOT, 'PERF.md'), perfMd);
  console.log(`\nWrote ${outPath}`);
  console.log(`Wrote PERF.md`);
}

function generatePerfMd(data) {
  const { machine, repos, total_files } = data;
  const succeeded = repos.filter(r => !r.skipped);

  const rows = succeeded.map(r => {
    const cp = r.cold_per_route;
    const wp = r.warm_per_route;
    return `| ${r.repo_id} | ${r.router} | ${r.file_count} | ${cp.median ?? 'N/A'} | ${cp.p95 ?? 'N/A'} | ${cp.max ?? 'N/A'} | ${wp.median ?? 'N/A'} | ${r.cold_total_ms} |`;
  }).join('\n');

  return `# RenderAdvisor — Performance Benchmark

> Generated: ${data.generated_at}

## Machine

| Field | Value |
|---|---|
| Platform | ${machine.platform} ${machine.arch} |
| CPU | ${machine.cpus} |
| RAM | ${machine.total_ram} |
| Node | ${machine.node} |

## Method

Each route file is timed individually with \`performance.now()\` bracketing three phases:
1. **Parse** — \`astParser.parseRouteFile()\` (Babel parse + AST traverse for exports/imports)
2. **Signal extraction** — \`signalExtractor.extractSignals()\` (regex + AST walk)
3. **Decision** — \`decisionEngine.computeRecommendation()\` (weighted scoring + override rules)

**Cold run**: first pass through all files in a repo (JIT not warmed).
**Warm run**: three additional passes averaged together.

Total files benchmarked: **${total_files}**

## Results (ms per route)

| Repo | Router | Files | Cold Median | Cold P95 | Cold Max | Warm Median | Cold Total |
|---|---|---|---|---|---|---|---|
${rows}

## Interpretation

- Median warm latency is the number most comparable to production use where the same process handles multiple analyses.
- Cold latency includes JIT compilation overhead and is relevant for serverless cold starts.
- P95 / max spike caused by: first-time Babel parse of large files, complex JSX trees.

## Notes

- Signal 5 (update frequency) returns a constant (5) in the current implementation; it adds zero compute time.
- The bottleneck is Babel parsing (\`@babel/parser\` + \`@babel/traverse\`), which is single-threaded.
`;
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
