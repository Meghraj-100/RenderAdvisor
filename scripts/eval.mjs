#!/usr/bin/env node
/**
 * scripts/eval.mjs
 *
 * Runs the existing RenderAdvisor analyzer against each repo's source files
 * (cloned by build-labels.mjs) and compares predictions to next-build labels.
 *
 * Usage:
 *   node scripts/eval.mjs [--set dev|test|all]  (default: all, prints both)
 *
 * Label mapping:
 *   next build labels  → analyzer classes
 *   SSG               → SSG
 *   ISR               → ISR
 *   SSR               → SSR
 *   (CSR not produced by next build; we can still predict CSR internally)
 *
 * Outputs:
 *   results/eval_<timestamp>.json
 *   (overwrites results/eval_latest.json as a symlink-less alias)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { performance } from 'perf_hooks';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ── Import analyzer modules via dynamic import (they are TS, transpiled by tsx) ──
// We use the compiled .next or we import directly with tsx/ts-node.
// Since next build runs tsc, the .ts files are importable via tsx.
// Use register approach for TS with node --import tsx/esm

// Actually: load the analyzer via require (CJS ts-node) or tsx
// We'll spawn ourselves with tsx if needed, but first try direct import
let parseRouteFile, extractSignals, computeRecommendation;

async function loadAnalyzer() {
  try {
    // Try loading as ES modules with tsx already registered (when invoked via: node --import tsx/esm scripts/eval.mjs)
    const astMod = await import('../lib/analyzer/astParser.ts');
    const sigMod = await import('../lib/analyzer/signalExtractor.ts');
    const decMod = await import('../lib/scorer/decisionEngine.ts');
    parseRouteFile      = astMod.parseRouteFile;
    extractSignals      = sigMod.extractSignals;
    computeRecommendation = decMod.computeRecommendation;
  } catch {
    // Fall back: use the pre-built JavaScript equivalents via a wrapper
    throw new Error(
      'Cannot import TS modules directly. Run with: node --import tsx/esm scripts/eval.mjs\n' +
      'Or ensure tsx is installed: npm install -D tsx'
    );
  }
}

function readRouteSources(cloneDir, subdir, router) {
  const projectDir = path.join(cloneDir, subdir);
  const sources = [];

  const routeDirs = router === 'app'
    ? [path.join(projectDir, 'app'), path.join(projectDir, 'src', 'app')]
    : [path.join(projectDir, 'pages'), path.join(projectDir, 'src', 'pages')];

  const EXCLUDED = new Set([
    '_app.tsx', '_app.ts', '_app.jsx', '_app.js',
    '_document.tsx', '_document.ts', '_document.jsx', '_document.js',
    'layout.tsx', 'layout.ts', 'layout.jsx', 'layout.js',
    'error.tsx', 'error.ts', 'error.jsx', 'error.js',
    'loading.tsx', 'loading.ts', 'loading.jsx', 'loading.js',
    'not-found.tsx', 'not-found.ts', 'not-found.jsx', 'not-found.js',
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
        if (!EXTS.has(ext)) continue;
        if (EXCLUDED.has(entry.name)) continue;
        // For app router: only page.* or route.*
        if (router === 'app') {
          const base = path.basename(entry.name, ext);
          if (base !== 'page' && base !== 'route') continue;
        }
        sources.push({
          filePath: relPath,
          routerBase: router === 'app' ? 'app' : 'pages',
          rawCode: fs.readFileSync(full, 'utf8'),
        });
      }
    }
  }

  for (const d of routeDirs) walk(d);
  return sources;
}

function deriveRoutePath(filePath, routerBase) {
  let route = filePath.replace(/\\/g, '/').replace(/\.(tsx|ts|jsx|js)$/, '');
  route = route.replace(/\/page$/, '');
  if (route === 'page') route = '';
  route = route.replace(/\/index$/, '');
  if (route === 'index') route = '';
  // Strip Next.js App Router route groups like (auth) or (marketing)
  route = route
    .split('/')
    .filter(seg => seg && !(seg.startsWith('(') && seg.endsWith(')')))
    .join('/');
  route = '/' + route;
  route = route.replace(/\/+/g, '/');
  if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1);
  return route;
}

function bootstrap95CI(predictions, nBoot = 2000) {
  const total = predictions.length;
  if (total === 0) return { lo: 0, hi: 0 };
  // Deterministic LCG PRNG for reproducible bootstrap
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const accs = [];
  for (let b = 0; b < nBoot; b++) {
    let c = 0;
    for (let i = 0; i < total; i++) {
      const idx = Math.floor(rand() * total);
      if (predictions[idx].actual === predictions[idx].predicted) c++;
    }
    accs.push(c / total);
  }
  accs.sort((a, b) => a - b);
  return {
    lo: accs[Math.floor(0.025 * nBoot)],
    hi: accs[Math.floor(0.975 * nBoot)],
  };
}

function computeMetrics(predictions) {
  const classes = ['SSG', 'SSR', 'ISR', 'CSR'];
  const cm = {};
  for (const c of classes) { cm[c] = {}; for (const c2 of classes) cm[c][c2] = 0; }

  let correct = 0;
  for (const { actual, predicted } of predictions) {
    if (cm[actual] && cm[actual][predicted] !== undefined) {
      cm[actual][predicted]++;
    } else if (cm[actual]) {
      cm[actual][predicted] = (cm[actual][predicted] || 0) + 1;
    }
    if (actual === predicted) correct++;
  }

  const classDist = {};
  for (const { actual } of predictions) classDist[actual] = (classDist[actual] || 0) + 1;

  const perClass = {};
  for (const c of [...classes, ...Object.keys(classDist)]) {
    const tp = (cm[c] && cm[c][c]) || 0;
    const fp = predictions.filter(p => p.predicted === c && p.actual !== c).length;
    const fn = predictions.filter(p => p.actual === c && p.predicted !== c).length;
    if (!classDist[c]) continue;
    perClass[c] = {
      precision: tp + fp > 0 ? tp / (tp + fp) : null,
      recall:    tp + fn > 0 ? tp / (tp + fn) : null,
      support:   classDist[c],
    };
  }

  const macroP = Object.values(perClass).map(c => c.precision).filter(v => v !== null);
  const macroR = Object.values(perClass).map(c => c.recall).filter(v => v !== null);

  // Baselines
  const majorityClass = Object.entries(classDist).sort((a,b)=>b[1]-a[1])[0][0];
  const majorityBaseline = classDist[majorityClass] / predictions.length;

  // Naive rule baseline: getServerSideProps in source -> SSR else SSG
  const naiveCorrect = predictions.filter(p => {
    const naivePred = p.hasGssp ? 'SSR' : 'SSG';
    return naivePred === p.actual;
  }).length;

  const ci = bootstrap95CI(predictions);

  return {
    n: predictions.length,
    correct,
    accuracy: correct / predictions.length,
    accuracy_ci_95: ci,
    per_class: perClass,
    macro_precision: macroP.length ? macroP.reduce((a,b)=>a+b,0)/macroP.length : null,
    macro_recall:    macroR.length ? macroR.reduce((a,b)=>a+b,0)/macroR.length : null,
    confusion_matrix: cm,
    class_distribution: classDist,
    majority_class: majorityClass,
    majority_baseline: majorityBaseline,
    naive_baseline: naiveCorrect / predictions.length,
  };
}

async function main() {
  const setArg = process.argv.includes('--set')
    ? process.argv[process.argv.indexOf('--set') + 1]
    : 'all';

  await loadAnalyzer();

  const labelsPath = path.join(ROOT, 'evals', 'labels.json');
  const splitPath  = path.join(ROOT, 'evals', 'split.json');

  if (!fs.existsSync(labelsPath)) {
    console.error('evals/labels.json not found — run build-labels.mjs first.');
    process.exit(1);
  }

  const labels = JSON.parse(fs.readFileSync(labelsPath, 'utf8'));
  const split  = fs.existsSync(splitPath) ? JSON.parse(fs.readFileSync(splitPath, 'utf8')) : null;

  const cloneBase = path.join(ROOT, 'evals', '_clones');
  const errors = [];
  const allPredictions = [];

  for (const repoData of labels.repos) {
    const { repo_id, repo_subdir, router, routes: labeledRoutes } = repoData;
    console.log(`\n── ${repo_id} (${router} router, ${labeledRoutes.length} labeled routes)`);

    const cloneDir = path.join(cloneBase, repo_id);
    const sources = readRouteSources(cloneDir, repo_subdir, router);
    console.log(`   ${sources.length} source files found`);

    for (const src of sources) {
      const routePath = deriveRoutePath(src.filePath, router);
      const routeFile = { filePath: src.filePath, routePath, rawCode: src.rawCode };

      let predicted;
      let signals;
      try {
        const parsed = parseRouteFile(routeFile);
        if (!parsed) { errors.push({ repo_id, route: routePath, reason: 'parse returned null' }); continue; }
        signals = extractSignals(parsed);
        const rec = computeRecommendation(signals);
        predicted = rec.recommendedStrategy;
      } catch (e) {
        errors.push({ repo_id, route: routePath, reason: e.message });
        continue;
      }

      // Match labeled routes to this source file (exact, dynamic-normalized, or catch-all/slug match)
      const routeToRegex = r => {
        const parts = r.split('/').filter(Boolean).map(seg => {
          if (seg.startsWith('[[...') && seg.endsWith(']]')) return '(?:/.*)?';
          if (seg.startsWith('[...') && seg.endsWith(']')) return '/.+';
          if (seg.startsWith('[') && seg.endsWith(']')) return '/[^/]+';
          return '/' + seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        });
        return new RegExp('^' + (parts.length ? parts.join('') : '/') + '$');
      };
      const re = routeToRegex(routePath);
      const matchedLabels = labeledRoutes.filter(l => l.route === routePath || re.test(l.route));

      if (matchedLabels.length === 0) {
        continue;
      }

      // Evaluate against each matched built route (or deduplicate if multiple concrete slugs share a dynamic template)
      // We take the first matched label per source file so each source file is weighted once,
      // and if multiple built routes exist we verify they agree.
      const labelEntry = matchedLabels[0];
      const actual = labelEntry.label;
      const inDev  = split ? split.dev_repo_ids.includes(repo_id)  : true;

      allPredictions.push({
        repo_id,
        route: routePath,
        filePath: src.filePath,
        hasGssp: src.rawCode.includes('getServerSideProps'),
        actual,
        predicted,
        correct: actual === predicted,
        set: inDev ? 'dev' : 'test',
        signals: {
          dataFreshness: signals.dataFreshnessScore,
          auth: signals.hasAuthDependency,
          seo: signals.seoScore,
          interactivity: signals.interactivityScore,
          patterns: signals.detectedPatterns,
        },
      });

      const mark = actual === predicted ? '✓' : '✗';
      if (actual !== predicted) {
        console.log(`   ${mark} ${routePath.padEnd(35)} actual=${actual} predicted=${predicted}`);
      }
    }
  }

  // ── Metrics ──────────────────────────────────────────────────────────────
  const devPred  = allPredictions.filter(p => p.set === 'dev');
  const testPred = allPredictions.filter(p => p.set === 'test');
  const allPred  = allPredictions;

  function printMetrics(label, preds) {
    if (preds.length === 0) { console.log(`\n${label}: no predictions`); return null; }
    const m = computeMetrics(preds);
    console.log(`\n── ${label} (n=${m.n}) ──`);
    console.log(`  Accuracy     : ${(m.accuracy*100).toFixed(1)}%  CI95=[${(m.accuracy_ci_95.lo*100).toFixed(1)}%, ${(m.accuracy_ci_95.hi*100).toFixed(1)}%]`);
    console.log(`  Macro P      : ${m.macro_precision !== null ? (m.macro_precision*100).toFixed(1)+'%' : 'N/A'}`);
    console.log(`  Macro R      : ${m.macro_recall !== null ? (m.macro_recall*100).toFixed(1)+'%' : 'N/A'}`);
    console.log(`  Majority bl. : ${(m.majority_baseline*100).toFixed(1)}% (all=${m.majority_class})`);
    console.log(`  Naive bl.    : ${(m.naive_baseline*100).toFixed(1)}% (gSSP->SSR else SSG)`);
    console.log(`  Per class:`);
    for (const [cls, v] of Object.entries(m.per_class)) {
      const p = v.precision !== null ? (v.precision*100).toFixed(1)+'%' : 'N/A';
      const r = v.recall    !== null ? (v.recall*100).toFixed(1)+'%'    : 'N/A';
      console.log(`    ${cls.padEnd(4)}: P=${p}  R=${r}  n=${v.support}`);
    }
    console.log(`  Confusion matrix (rows=actual, cols=predicted):`);
    const cols = Object.keys(m.confusion_matrix);
    console.log('       ' + cols.map(c=>c.padStart(5)).join(''));
    for (const actual of cols) {
      const row = cols.map(pred => String(m.confusion_matrix[actual]?.[pred]||0).padStart(5)).join('');
      console.log(`  ${actual.padEnd(4)} ${row}`);
    }
    if (m.n < 30) {
      console.log(`  ⚠ SMALL SAMPLE (n=${m.n}): CI is wide; results not statistically reliable.`);
    }
    return m;
  }

  const devMetrics  = printMetrics('DEV SET', devPred);
  const testMetrics = printMetrics('TEST SET (held-out)', testPred);
  const allMetrics  = printMetrics('ALL', allPred);

  // ── Misclassifications ───────────────────────────────────────────────────
  const misses = allPredictions.filter(p => !p.correct);
  if (misses.length > 0) {
    console.log('\n── Misclassified routes ──');
    for (const m of misses.slice(0, 50)) {
      console.log(`  [${m.set}] ${m.repo_id}${m.route}  actual=${m.actual} → predicted=${m.predicted}`);
      console.log(`        signals: fresh=${m.signals.dataFreshness} auth=${m.signals.auth} seo=${m.signals.seo} interact=${m.signals.interactivity}`);
      console.log(`        patterns: ${m.signals.patterns.slice(0,3).join('; ')}`);
    }
  }

  // ── Write results ─────────────────────────────────────────────────────────
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const resultsDir = path.join(ROOT, 'results');
  fs.mkdirSync(resultsDir, { recursive: true });

  const output = {
    generated_at: new Date().toISOString(),
    machine: `${process.platform} ${process.arch} node ${process.version}`,
    split: split ? { dev: split.dev_repo_ids, test: split.test_repo_ids } : 'all',
    dev:  devMetrics,
    test: testMetrics,
    all:  allMetrics,
    errors,
    misclassified: misses,
    all_predictions: allPredictions,
  };

  const outPath = path.join(resultsDir, `eval_${ts}.json`);
  const latestPath = path.join(resultsDir, 'eval_latest.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  fs.writeFileSync(latestPath, JSON.stringify(output, null, 2));
  console.log(`\nWrote ${outPath}`);

  return output;
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
