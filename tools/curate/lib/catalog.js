// Reading, writing and re-scoring catalog/curated.json.
import fs from 'node:fs';
import { WEIGHTS, OSES, installPart, totalScore } from './score.js';
import { recipeFingerprint } from './recipes.js';

export function readCatalog(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// UTF-8, 2-space indent, trailing newline: the bytes the signature covers.
export function writeCatalog(file, cat) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cat, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// Verification results from an earlier catalog, kept while the recipe's
// downloads (their sha256 list) are unchanged. A held-back platform (an older
// release, because the newest needs a newer glibc) stays while the newest
// release is still the one that failed.
export function carryVerification(apps, previous) {
  const old = new Map((previous?.apps || []).map((a) => [a.id, a]));
  let kept = 0;
  for (const a of apps) {
    const p = old.get(a.id);
    for (const os of OSES) {
      const now = a.platforms[os], then = p?.platforms?.[os];
      if (!now || !then) continue;
      if (then.heldBack && then.heldBack.fingerprint === recipeFingerprint(now.recipe)) {
        a.platforms[os] = then;
        kept++;
      } else if (then.verified && recipeFingerprint(now.recipe) === recipeFingerprint(then.recipe)) {
        now.verified = then.verified;
        kept++;
      }
    }
  }
  return kept;
}

// Apply one OS's verify results: { os, at, results: { id: { fingerprint, verified, replacement? } } }
// replacement: a whole platform (older release, verified, with heldBack) to use instead.
// verification.<os> is set only by a complete run (res.complete), or with markChecked:
// once it is set the app hides every app not verified on that OS.
export function applyResults(cat, res, { markChecked = false } = {}) {
  let applied = 0;
  for (const a of cat.apps) {
    const r = res.results[a.id];
    const p = a.platforms[res.os];
    if (!r || !p || !r.verified) continue;
    if (r.fingerprint !== recipeFingerprint(p.recipe)) continue;   // the recipe changed since
    if (r.replacement) a.platforms[res.os] = r.replacement;         // an older release that works here
    else p.verified = r.verified;
    applied++;
  }
  cat.verification = { linux: null, windows: null, mac: null, ...cat.verification };
  if (res.complete !== false || markChecked) cat.verification[res.os] = res.at;
  return applied;
}

// Recompute the install part (and the total) after verification.
export function rescore(cat) {
  for (const a of cat.apps) {
    a.scoreParts.install = installPart(a.platforms);
    a.score = totalScore(a.scoreParts);
  }
  cat.weights = WEIGHTS;
  return cat;
}
