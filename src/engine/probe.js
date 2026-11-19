// Probe: read a repository's facts without cloning it.
// Three API calls (repo, root listing, releases); everything else comes from
// raw.githubusercontent.com.

const MANIFESTS = [
  'package.json', 'pyproject.toml', 'setup.cfg', 'setup.py', 'requirements.txt', '.python-version',
  'Cargo.toml', 'go.mod', 'Dockerfile', 'compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml',
];
const PY_ENTRY_FILES = ['app.py', 'main.py', 'webui.py', 'server.py', 'run.py', 'streamlit_app.py', 'launch.py', 'gradio_app.py'];
const MAX_TEXT = 400_000;

// fresh: skip the stale-while-revalidate shortcut (update checks need today's answer)
export async function probe(gh, owner, repo, { fresh = false } = {}) {
  const o = fresh ? { revalidate: true } : {};
  const info = await gh.repo(owner, repo, o);
  owner = info.owner.login;
  repo = info.name;
  const ref = info.default_branch;
  const [root, releases] = await Promise.all([
    gh.contents(owner, repo, ref, '', o).catch(() => null),
    gh.releases(owner, repo, 6, o).catch(() => null),
  ]);

  const files = Array.isArray(root) ? root.map((e) => ({ name: e.name, type: e.type, size: e.size })) : [];
  const byLower = new Map(files.map((f) => [f.name.toLowerCase(), f]));
  const present = (name) => byLower.get(name.toLowerCase())?.name;

  const readmeName = files.find((f) => f.type === 'file' && /^readme(\.(md|markdown|rst|txt|org))?$/i.test(f.name))?.name || null;
  const wanted = MANIFESTS.map(present).filter(Boolean);
  if (readmeName) wanted.push(readmeName);
  if (present('Cargo.toml')) wanted.push('src/main.rs');
  if (present('go.mod')) wanted.push('main.go');
  if (present('requirements.txt') || present('pyproject.toml')) {
    for (const f of PY_ENTRY_FILES) if (present(f)) wanted.push(present(f));
  }

  const texts = await Promise.all(wanted.map((f) => gh.raw(owner, repo, ref, f, o).catch(() => null)));
  const manifests = {};
  wanted.forEach((f, i) => { if (texts[i] != null) manifests[f] = String(texts[i]).slice(0, MAX_TEXT); });
  const readme = readmeName ? manifests[readmeName] ?? null : null;
  if (readmeName) delete manifests[readmeName];

  return {
    owner,
    repo,
    id: `${owner}/${repo}`.toLowerCase(),
    ref,
    fetchedAt: Date.now(),
    info: {
      fullName: info.full_name,
      description: info.description || '',
      homepage: info.homepage || '',
      hasPages: Boolean(info.has_pages),
      stars: info.stargazers_count,
      forks: info.forks_count,
      openIssues: info.open_issues_count,
      language: info.language,
      topics: info.topics || [],
      license: info.license?.spdx_id && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : (info.license?.name || null),
      archived: Boolean(info.archived),
      fork: Boolean(info.fork),
      createdAt: info.created_at,
      pushedAt: info.pushed_at,
      avatar: info.owner.avatar_url,
      htmlUrl: info.html_url,
    },
    files,
    manifests,
    readmeName,
    readme,
    releases: (Array.isArray(releases) ? releases : [])
      .filter((r) => !r.draft)
      .map((r) => ({
        tag: r.tag_name,
        name: r.name || r.tag_name,
        prerelease: Boolean(r.prerelease),
        publishedAt: r.published_at,
        assets: (r.assets || []).map((a) => ({
          name: a.name,
          size: a.size,
          url: a.browser_download_url,
          digest: a.digest || null,
          downloads: a.download_count,
        })),
      })),
  };
}

export function sourceTarballUrl(facts, ref = facts.ref) {
  return `https://codeload.github.com/${facts.owner}/${facts.repo}/tar.gz/${encodeURIComponent(ref)}`;
}
