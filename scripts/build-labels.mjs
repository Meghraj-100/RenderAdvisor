#!/usr/bin/env node
/**
 * scripts/build-labels.mjs
 *
 * For each repo in evals/manifest.json:
 *   1. Shallow-fetch (or reuse) the repo at the pinned SHA
 *   2. npm install + next build (with SKIP_ENV_VALIDATION=1 / dummy env)
 *   3. Parse `next build` stdout for the route table
 *   4. Map Next.js symbols -> labels:
 *        ○  -> SSG   (static, no data)
 *        ●  -> SSG   (static with getStaticProps / generateStaticParams, no revalidate)
 *        ●  + "ISR" (or Revalidate column) -> ISR
 *        ƒ / λ -> SSR (dynamic / server-rendered on demand)
 *        (we never invent CSR labels from build output; CSR is a client pattern
 *         Next.js doesn't surface as a build route label)
 *   5. Write evals/labels.json
 *
 * Skips a repo on any build failure; reports the error; never guesses labels.
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EVALS_DIR = path.join(ROOT, 'evals');
const CLONE_BASE = path.join(ROOT, 'evals', '_clones');
const MANIFEST_PATH = path.join(EVALS_DIR, 'manifest.json');
const LABELS_PATH = path.join(EVALS_DIR, 'labels.json');

const ISR_MARKER = /ISR:\s*(\d+)\s*s|\b(\d+[smhdw])\s*$/i;
const DYNAMIC_SYM = /^[ƒλ]/u;

// Regex for a route table line. Captures: symbol, route path
const ROUTE_LINE = /^\s*(?:[│├└┌]\s*)?([○●ƒλ])\s+(\/[^\s]*)(.*)$/u;

function label(symbol, rest) {
  if (DYNAMIC_SYM.test(symbol)) return 'SSR';
  if (ISR_MARKER.test(rest) || /\bISR\b/i.test(rest)) return 'ISR';
  return 'SSG';
}

function parseRouteTable(output) {
  const routes = [];
  const seen = new Set();
  for (const raw of output.split(/\r?\n/)) {
    const m = raw.match(ROUTE_LINE);
    if (!m) continue;
    const sym = m[1];
    const route = m[2].trim();
    const rest = m[3] || '';
    if (route.startsWith('/api/') || route === '/api' || route === '/_not-found' || route === '/_app') continue;
    if (seen.has(route)) continue;
    seen.add(route);
    routes.push({ route, label: label(sym, rest), symbol: sym, raw_line: raw.trim() });
  }
  return routes;
}

function detectRouter(projectDir, fallback) {
  const hasApp = fs.existsSync(path.join(projectDir, 'app')) || fs.existsSync(path.join(projectDir, 'src', 'app'));
  const hasPages = fs.existsSync(path.join(projectDir, 'pages')) || fs.existsSync(path.join(projectDir, 'src', 'pages'));
  if (hasApp && !hasPages) return 'app';
  if (hasPages && !hasApp) return 'pages';
  if (hasApp && hasPages) return 'both';
  return fallback;
}

function run(cmd, cwd, env = {}) {
  return spawnSync(cmd, {
    cwd,
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 150 * 1000, // 2.5 min
  });
}

async function main() {
  fs.mkdirSync(CLONE_BASE, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const allLabels = [];
  const skipped = [];

  for (const repo of manifest.repos) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`REPO: ${repo.id}  (${repo.url}  subdir=${repo.subdir || '.'})`);
    console.log('='.repeat(60));

    const cloneDir = path.join(CLONE_BASE, repo.id);
    const projectDir = repo.subdir ? path.join(cloneDir, repo.subdir) : cloneDir;

    // ── 1. Shallow fetch at pinned SHA ──────────────────────────────────────
    if (!fs.existsSync(path.join(cloneDir, '.git'))) {
      fs.mkdirSync(cloneDir, { recursive: true });
      console.log(`  Fetching ${repo.url} @ ${repo.sha.slice(0, 7)} …`);

      const initRes = run(`git init`, cloneDir);
      if (initRes.status !== 0) {
        skipped.push({ id: repo.id, reason: `git init failed: ${initRes.stderr}` });
        continue;
      }

      run(`git remote add origin "${repo.url}"`, cloneDir);

      if (repo.subdir) {
        run(`git config core.sparseCheckout true`, cloneDir);
        fs.mkdirSync(path.join(cloneDir, '.git', 'info'), { recursive: true });
        fs.writeFileSync(path.join(cloneDir, '.git', 'info', 'sparse-checkout'), `${repo.subdir}\n`);
      }

      const fetchRes = run(`git fetch --depth 1 origin ${repo.sha}`, cloneDir);
      if (fetchRes.status !== 0) {
        console.error(`  ✗ Fetch failed:\n${fetchRes.stderr}`);
        skipped.push({ id: repo.id, reason: `git fetch failed: ${fetchRes.stderr.slice(0, 200)}` });
        continue;
      }

      const checkoutRes = run(`git checkout FETCH_HEAD`, cloneDir);
      if (checkoutRes.status !== 0) {
        console.error(`  ✗ Checkout failed:\n${checkoutRes.stderr}`);
        skipped.push({ id: repo.id, reason: `git checkout failed` });
        continue;
      }
    } else {
      console.log(`  Reusing existing clone at ${cloneDir}`);
    }

    if (!fs.existsSync(projectDir)) {
      console.error(`  ✗ Project dir not found: ${projectDir}`);
      skipped.push({ id: repo.id, reason: `dir ${repo.subdir} not found` });
      continue;
    }

    // ── 2. npm install ──────────────────────────────────────────────────────
    if (!fs.existsSync(path.join(projectDir, 'node_modules'))) {
      console.log('  npm install …');
      const installRes = run('npm install --no-audit --no-fund --legacy-peer-deps', projectDir, {
        NEXT_TELEMETRY_DISABLED: '1',
      });
      if (installRes.status !== 0) {
        console.error(`  ✗ npm install failed:\n${(installRes.stderr || '').slice(-400)}`);
        skipped.push({ id: repo.id, reason: `npm install failed` });
        continue;
      }
    } else {
      console.log('  Reusing existing node_modules');
    }

    // ── 3. next build ───────────────────────────────────────────────────────
    console.log('  next build …');
    const buildEnv = {
      NEXT_TELEMETRY_DISABLED: '1',
      SKIP_ENV_VALIDATION: '1',
      NODE_ENV: 'production',
      CONTENTFUL_SPACE_ID: 'dummy',
      CONTENTFUL_ACCESS_TOKEN: 'dummy',
      CONTENTFUL_PREVIEW_ACCESS_TOKEN: 'dummy',
      SANITY_API_READ_TOKEN: 'dummy',
      NEXT_PUBLIC_SANITY_PROJECT_ID: 'dummy',
      NEXT_PUBLIC_SANITY_DATASET: 'production',
      IRON_SESSION_PASSWORD: 'complexpasswordatleast32characters!!',
      SUPABASE_URL: 'https://dummy.supabase.co',
      SUPABASE_ANON_KEY: 'dummy',
      NEXT_PUBLIC_SUPABASE_URL: 'https://dummy.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'dummy',
      DATABASE_URL: 'postgresql://dummy:dummy@localhost:5432/dummy',
      NEXTAUTH_SECRET: 'dummy_secret_at_least_32_characters_long',
      NEXTAUTH_URL: 'http://localhost:3000',
    };
    const nextBin = path.join(projectDir, 'node_modules', 'next', 'dist', 'bin', 'next');
    const buildCmd = fs.existsSync(nextBin) ? `node "${nextBin}" build` : 'npx next build';
    let buildRes = run(buildCmd, projectDir, buildEnv);
    let buildOutput = (buildRes.stdout || '') + '\n' + (buildRes.stderr || '');

    if (buildRes.status !== 0 && buildOutput.includes('SecurityFatalError')) {
      console.log('  Retrying next build after SecurityFatalError nudge …');
      buildRes = run(buildCmd, projectDir, buildEnv);
      buildOutput = (buildRes.stdout || '') + '\n' + (buildRes.stderr || '');
    }

    if (buildRes.status !== 0) {
      console.error(`  ✗ next build failed (exit ${buildRes.status})`);
      const lines = buildOutput.split(/\r?\n/).filter(Boolean);
      console.error(lines.slice(-15).join('\n'));
      skipped.push({ id: repo.id, reason: `next build exited ${buildRes.status}: ${lines.slice(-3).join(' | ')}` });
      continue;
    }

    // ── 4. Parse route table ────────────────────────────────────────────────
    const routes = parseRouteTable(buildOutput);
    if (routes.length === 0) {
      console.warn('  ⚠ No routes parsed from build output');
      const relevant = buildOutput.split(/\r?\n/).filter(l => /Route|○|●|ƒ|λ/.test(l)).slice(0, 20);
      console.warn(relevant.join('\n'));
      skipped.push({ id: repo.id, reason: 'no routes parsed from next build output' });
      continue;
    }

    const detectedRouter = detectRouter(projectDir, repo.router);
    console.log(`  ✓ ${routes.length} routes parsed (router=${detectedRouter})`);
    for (const r of routes) {
      console.log(`    ${r.symbol}  ${r.route.padEnd(40)}  -> ${r.label}`);
    }

    allLabels.push({
      repo_id: repo.id,
      repo_url: repo.url,
      repo_subdir: repo.subdir,
      repo_sha: repo.sha,
      router: detectedRouter,
      label_source: 'next build',
      routes: routes.map(r => ({
        route: r.route,
        label: r.label,
        next_symbol: r.symbol,
        raw_line: r.raw_line,
      })),
    });
  }

  // ── 5. Summary ────────────────────────────────────────────────────────────
  const totalRoutes = allLabels.reduce((s, r) => s + r.routes.length, 0);
  const classDist = {};
  for (const repo of allLabels) {
    for (const rt of repo.routes) {
      classDist[rt.label] = (classDist[rt.label] || 0) + 1;
    }
  }

  console.log(`\n${'='.repeat(60)}`);
  console.log('SUMMARY');
  console.log('='.repeat(60));
  console.log(`Repos succeeded: ${allLabels.length} / ${manifest.repos.length}`);
  console.log(`Total routes:    ${totalRoutes}`);
  console.log('Class distribution:', classDist);
  if (skipped.length) {
    console.log('\nSkipped repos:');
    for (const s of skipped) console.log(`  ${s.id}: ${s.reason}`);
  }

  const output = {
    generated_at: new Date().toISOString(),
    total_routes: totalRoutes,
    class_distribution: classDist,
    skipped,
    repos: allLabels,
    note: 'CSR is not a label Next.js build output produces. CSR routes appear as ○ (static shell) or ƒ (dynamic). We label by what next build reports.',
  };
  fs.writeFileSync(LABELS_PATH, JSON.stringify(output, null, 2));
  console.log(`\nWrote ${LABELS_PATH}`);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
