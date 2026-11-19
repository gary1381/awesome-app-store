// Gates and score. The weights are the contract's (docs/CATALOG_FORMAT.md);
// how each part is made from the signals is written out in docs/CURATION.md.
import { daysSince } from './text.js';

export const WEIGHTS = { usage: 0.30, maturity: 0.20, maintenance: 0.20, friendly: 0.15, install: 0.15 };
export const GATES = ['license', 'archived', 'release', 'recipe'];
export const OSES = ['linux', 'windows', 'mac'];
const RELEASE_MAX_DAYS = 730;

// --- gates --------------------------------------------------------------------

// The first gate an app fails, or null. app.signals and app.platforms must be set.
export function failedGate(app, now = Date.now()) {
  const s = app.signals;
  if (app.flathubFree === false) return { gate: 'license', why: 'Flathub lists it as not free' };
  if (!app.license) return { gate: 'license', why: 'no open-source license on GitHub or Flathub' };
  if (s.archived) return { gate: 'archived', why: 'the GitHub repo is archived' };
  if (app.eol) return { gate: 'archived', why: 'Flathub marks it end-of-life' };
  if (!s.lastRelease) return { gate: 'release', why: 'no dated release' };
  if (daysSince(s.lastRelease, now) > RELEASE_MAX_DAYS) return { gate: 'release', why: `last release ${s.lastRelease.slice(0, 10)}` };
  const usable = OSES.filter((os) => app.platforms[os] && app.platforms[os].verified?.ok !== false);
  if (!usable.length) return { gate: 'recipe', why: Object.keys(app.platforms).length ? 'every pinned recipe failed verification' : 'no pinned recipe for any OS' };
  return null;
}

// --- score --------------------------------------------------------------------

// log10(1+x) scaled so the pool's 95th percentile maps to 1.
export function logScaler(values) {
  const logs = values.filter((v) => v > 0).map((v) => Math.log10(1 + v)).sort((a, b) => a - b);
  const p95 = logs.length ? logs[Math.floor(0.95 * (logs.length - 1))] : 1;
  return (x) => (x > 0 && p95 > 0 ? Math.min(1, Math.log10(1 + x) / p95) : 0);
}

// 1 when newer than `full` days, 0 at `zero` days, straight line between.
export function recency(iso, full, zero, now = Date.now()) {
  const d = daysSince(iso, now);
  if (!Number.isFinite(d)) return 0;
  return d <= full ? 1 : d >= zero ? 0 : (zero - d) / (zero - full);
}

export function installPart(platforms) {
  const v = OSES.filter((os) => platforms[os]).map((os) => {
    const ok = platforms[os].verified?.ok;
    return ok === true ? 1 : ok === false ? 0 : 0.5;
  });
  return v.length ? Math.max(...v) : 0;
}

const r3 = (x) => Math.round(x * 1000) / 1000;

// scalers: { flathub, brew, downloads, repology } from makeScalers(pool)
export function scoreParts(app, scalers, now = Date.now()) {
  const s = app.signals;
  const u = [scalers.flathub(s.flathubInstalls || 0), scalers.brew(s.brewInstalls30d || 0), scalers.downloads(s.githubDownloads || 0)];
  const usage = 0.6 * Math.max(...u) + 0.4 * (u.reduce((a, b) => a + b, 0) / u.length);
  const ageYears = Number.isFinite(daysSince(app.since, now)) ? daysSince(app.since, now) / 365 : 0;
  const maturity = 0.6 * scalers.repology(s.repologyRepos || 0) + 0.4 * Math.min(1, ageYears / 8);
  const rel = recency(s.lastRelease, 90, RELEASE_MAX_DAYS, now);
  const maintenance = s.archived ? 0 : app.pushedAt ? 0.75 * rel + 0.25 * recency(app.pushedAt, 30, 365, now) : rel;
  const p = app.platforms;
  const cover = (p.windows ? 0.45 : 0) + (p.mac ? 0.30 : 0) + (p.linux ? 0.25 : 0);
  const friendly = 0.25 * (app.kind === 'gui' ? 1 : 0.5) + 0.35 * cover + 0.2 * (app.screenshots?.length ? 1 : 0) + 0.2 * (app.summary_zh_source === 'flathub' ? 1 : 0);
  return { usage: r3(usage), maturity: r3(maturity), maintenance: r3(maintenance), friendly: r3(friendly), install: installPart(p) };
}

export function totalScore(parts) {
  return r3(Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + w * (parts[k] || 0), 0));
}

export function makeScalers(apps) {
  const col = (k) => apps.map((a) => a.signals[k] || 0);
  return {
    flathub: logScaler(col('flathubInstalls')),
    brew: logScaler(col('brewInstalls30d')),
    downloads: logScaler(col('githubDownloads')),
    repology: logScaler(col('repologyRepos')),
  };
}

// Words, not numbers, in the app ("很多人在用"). From the raw usage signals,
// so a tier means the same thing from one night to the next.
export const USAGE_TIERS = [
  ['very-high', { flathubInstalls: 30_000, brewInstalls30d: 5_000, githubDownloads: 1_000_000 }],
  ['high', { flathubInstalls: 8_000, brewInstalls30d: 1_000, githubDownloads: 200_000 }],
  ['medium', { flathubInstalls: 1_500, brewInstalls30d: 150, githubDownloads: 20_000 }],
];
export function usageTier(signals) {
  for (const [tier, min] of USAGE_TIERS) if (Object.entries(min).some(([k, v]) => (signals[k] || 0) >= v)) return tier;
  return 'low';
}
