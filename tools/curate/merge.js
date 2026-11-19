#!/usr/bin/env node
// Merge verify.js results (one file per OS) into the catalog, re-score the
// install part, and sign. CI's publish job runs this.
//
//   node tools/curate/merge.js [--catalog catalog/curated.json] [--no-sign] results-linux.json results-windows.json …
import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readCatalog, writeCatalog, applyResults, rescore } from './lib/catalog.js';
import { signCatalogFile, CATALOG } from './sign.js';

export function merge(catalogFile, resultFiles, { sign = true } = {}) {
  const cat = readCatalog(catalogFile);
  if (!cat) throw new Error(`Cannot read ${catalogFile}`);
  for (const f of resultFiles) {
    const res = JSON.parse(fs.readFileSync(f, 'utf8'));
    const n = applyResults(cat, res);
    console.error(`[merge] ${path.basename(f)}: ${res.os}, ${n} results applied (ok ${res.counts?.ok}, failed ${res.counts?.failed}, skipped ${res.counts?.skipped})`);
  }
  rescore(cat);
  cat.apps.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  writeCatalog(catalogFile, cat);
  if (sign) signCatalogFile(catalogFile);
  return cat;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { catalog: { type: 'string' }, 'no-sign': { type: 'boolean' } } });
  merge(v.catalog ? path.resolve(v.catalog) : CATALOG, positionals, { sign: !v['no-sign'] });
}
