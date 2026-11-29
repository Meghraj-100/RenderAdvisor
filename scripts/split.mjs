#!/usr/bin/env node
/**
 * scripts/split.mjs
 *
 * Deterministically assigns repos to dev (60%) and held-out test (40%) sets.
 * Split is BY REPO so there is no data leakage between train and test routes.
 * Saves evals/split.json.
 *
 * Run after build-labels.mjs.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT       = path.resolve(__dirname, '..');
const LABELS_PATH = path.join(ROOT, 'evals', 'labels.json');
const SPLIT_PATH  = path.join(ROOT, 'evals', 'split.json');

function main() {
  if (!fs.existsSync(LABELS_PATH)) {
    console.error('labels.json not found — run build-labels.mjs first.');
    process.exit(1);
  }
  const labels = JSON.parse(fs.readFileSync(LABELS_PATH, 'utf8'));
  const repos = labels.repos;

  if (repos.length < 2) {
    console.error(`Only ${repos.length} repo(s) succeeded. Need at least 2 for a train/test split.`);
    process.exit(1);
  }

  // Sort by repo_id for determinism, then split 60/40
  const sorted = [...repos].sort((a, b) => a.repo_id.localeCompare(b.repo_id));
  const cutoff  = Math.max(1, Math.ceil(sorted.length * 0.6));
  const devIds  = sorted.slice(0, cutoff).map(r => r.repo_id);
  const testIds = sorted.slice(cutoff).map(r => r.repo_id);

  const devRoutes  = repos.filter(r => devIds.includes(r.repo_id))
    .flatMap(r => r.routes.map(rt => ({ ...rt, repo_id: r.repo_id, router: r.router })));
  const testRoutes = repos.filter(r => testIds.includes(r.repo_id))
    .flatMap(r => r.routes.map(rt => ({ ...rt, repo_id: r.repo_id, router: r.router })));

  const split = {
    generated_at: new Date().toISOString(),
    dev_repo_ids:  devIds,
    test_repo_ids: testIds,
    dev_routes:    devRoutes.length,
    test_routes:   testRoutes.length,
  };

  fs.writeFileSync(SPLIT_PATH, JSON.stringify(split, null, 2));
  console.log('Dev repos  :', devIds.join(', '), `(${devRoutes.length} routes)`);
  console.log('Test repos :', testIds.join(', '), `(${testRoutes.length} routes)`);
  console.log('Wrote', SPLIT_PATH);
}

main();
