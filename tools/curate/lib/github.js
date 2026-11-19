// GitHub signals in batches: one GraphQL query answers for 50 repos.
// The token comes from GITHUB_TOKEN and is only ever put in a request header.
import { pickAsset } from '../../../src/engine/platform.js';

const FIELDS = `nameWithOwner stargazerCount isArchived isFork createdAt pushedAt homepageUrl description
  licenseInfo { spdxId } owner { avatarUrl }
  latestRelease { tagName publishedAt releaseAssets(first: 60) { nodes { name size downloadCount digest } } }`;

export function token() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
}

// repos: lowercase "owner/repo" strings → Map(repo → signals | null)
export async function githubSignals(f, repos, { batch = 50, log = () => {} } = {}) {
  const out = new Map();
  const tok = token();
  const list = [...new Set(repos)].filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r)).sort();
  const stats = { calls: 0, cost: 0, failed: 0 };

  const ask = async (part) => {
    const q = `query { rateLimit { cost remaining } ${part.map((r, k) => {
      const [o, n] = r.split('/');
      return `r${k}: repository(owner: "${o}", name: "${n}") { ${FIELDS} }`;
    }).join('\n')} }`;
    let d;
    try {
      d = await f.get('https://api.github.com/graphql', {
        method: 'POST',
        body: JSON.stringify({ query: q }),
        key: 'graphql ' + q,
        headers: tok ? { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' },
        allow404: false,
      });
    } catch (err) {
      stats.failed++;
      log(`github: a batch of ${part.length} failed (${err.message.replace(/Bearer \S+/g, 'Bearer …')})`);
      return;
    }
    stats.calls++;
    stats.cost += d?.data?.rateLimit?.cost || 0;
    // a batch with very large releases can hit GitHub's per-query limits: ask again in halves
    if ((d?.errors || []).some((e) => e.type === 'RESOURCE_LIMITS_EXCEEDED') && part.length > 3) {
      const h = Math.ceil(part.length / 2);
      await ask(part.slice(0, h));
      await ask(part.slice(h));
      return;
    }
    part.forEach((r, k) => out.set(r, d?.data?.[`r${k}`] ? shape(d.data[`r${k}`]) : null));
  };

  for (let i = 0; i < list.length; i += batch) await ask(list.slice(i, i + batch));
  log(`github: ${list.length} repos, ${stats.calls} GraphQL queries (cost ${stats.cost}), ${stats.failed} failed, ${[...out.values()].filter((v) => !v).length} not found`);
  out.queries = stats.calls;
  return out;
}

function shape(r) {
  const rel = r.latestRelease;
  const assets = (rel?.releaseAssets?.nodes || []).filter(Boolean);
  const spdx = r.licenseInfo?.spdxId;
  return {
    repo: r.nameWithOwner,
    stars: r.stargazerCount,
    archived: r.isArchived,
    fork: r.isFork,
    createdAt: r.createdAt,
    pushedAt: r.pushedAt,
    homepage: r.homepageUrl || null,
    description: r.description || '',
    license: spdx && spdx !== 'NOASSERTION' ? spdx : null,
    avatar: r.owner?.avatarUrl || null,
    release: rel ? { tag: rel.tagName, publishedAt: rel.publishedAt } : null,
    downloads: assets.reduce((s, a) => s + (a.downloadCount || 0), 0),
    assets: assets.map((a) => ({ name: a.name, size: a.size, digest: a.digest || null })),
  };
}

// What the latest release could give each OS, judged by file names and
// GitHub's sha256 digests. The REST probe confirms it before anything is pinned.
export function predictAssets(sig) {
  const assets = (sig?.assets || []).filter((a) => a.digest);
  const name = sig?.repo?.split('/')[1] || '';
  const lin = pickAsset(assets, { os: 'linux', arch: 'x64', libc: 'gnu' }, name).filter((a) => ['appimage', 'tar', 'zip'].includes(a.format));
  const relabel = assets.map((a) => (/portable/i.test(a.name) && !/(linux|mac|darwin|osx)/i.test(a.name) ? { ...a, name: a.name.replace(/portable/i, 'portable-windows') } : a));
  const win = pickAsset(relabel, { os: 'windows', arch: 'x64' }, name).filter((a) => windowsPortable(a));
  const mac = pickAsset(assets, { os: 'mac', arch: 'arm64' }, name).filter((a) => ['dmg', 'zip'].includes(a.format));
  return { linux: lin[0] || null, windows: win[0] || null, mac: mac[0] || null, gui: (sig?.assets || []).some((a) => /\.(appimage|dmg)$/i.test(a.name)) };
}

// A Windows asset we can unpack and run as is: a zip, or an exe that says it is portable.
export function windowsPortable(a) {
  if (/(^|[-_. ])(setup|install|installer|msi)([-_. ]|$)/i.test(a.name)) return false;
  if (a.format === 'zip') return true;
  return a.format === 'exe' && /portable/i.test(a.name);
}
