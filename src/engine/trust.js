// Trust signals shown beside the Install button. They inform, they don't block.

const YEAR = 365 * 24 * 3600 * 1000;

export function trustReport(facts, candidate, { sandbox = false } = {}) {
  const i = facts.info;
  const now = Date.now();
  const signals = [];
  const add = (level, text) => signals.push({ level, text });   // good | info | warn

  if (i.stars >= 5000) add('good', `${fmt(i.stars)} stars: widely used`);
  else if (i.stars >= 500) add('good', `${fmt(i.stars)} stars`);
  else add('warn', `${fmt(i.stars)} stars: few people use this yet`);

  const age = (now - Date.parse(i.createdAt)) / YEAR;
  if (age < 0.25) add('warn', 'Created less than 3 months ago');
  const idle = (now - Date.parse(i.pushedAt)) / YEAR;
  if (i.archived) add('warn', 'Archived by its owner: no more updates');
  else if (idle > 2) add('warn', `No changes for ${Math.floor(idle)} years`);
  else if (idle < 0.25) add('good', 'Updated in the last 3 months');

  if (i.license) add('good', `License: ${i.license}`);
  else add('warn', 'No license file: reuse rights are unclear');
  if (i.fork) add('info', 'This repo is a fork of another project');

  if (candidate) {
    if (candidate.checksum && candidate.strategy.startsWith('release')) add('good', 'Download is checked against GitHub\'s sha256');
    else if (candidate.strategy.startsWith('release')) add('info', 'No checksum published for this download');
    if (candidate.registryLinked) add('good', 'The package registry entry links back to this repo');
    if (candidate.runsInstallScripts) add('warn', 'Installing runs the project\'s own build or setup scripts');
    if (candidate.strategy === 'container' || candidate.strategy === 'container-build') add('good', 'Runs inside a container');
    else if (candidate.kind === 'gui') add('info', 'Desktop programs run with your normal user rights');
    else if (sandbox) add('good', 'Runs sandboxed: sees only its own folder and folders you pick');
    else add('info', 'Runs with your normal user rights (no sandbox on this computer)');
  }

  const warns = signals.filter((s) => s.level === 'warn').length;
  const level = i.archived || warns >= 3 ? 'care' : i.stars >= 1000 && warns <= 1 ? 'known' : 'ok';
  const label = { known: 'Well known', ok: 'Looks fine', care: 'Take care' }[level];
  return { level, label, signals };
}

function fmt(n) {
  return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
}
