// Strategy ladder: repo facts → ranked install candidates, each carrying a typed
// recipe. Candidates whose runtime is missing stay in the list with a reason, so
// the user sees why a route is closed.
import { currentPlatform, pickAsset, webBundleCandidates, platformLabel } from './platform.js';
import {
  readPython, pythonRequest, detectPyApp, readPackageJson, npmBins, readCargo, readGoModule, parseDockerRuns,
} from './manifests.js';
import { sourceTarballUrl } from './probe.js';

const CLI_WORDS = /\b(cli|command[- ]line|terminal|tui|shell|console|grep|fuzzy finder)\b/i;
const GUI_WORDS = /\b(desktop|gui|electron|qt|gtk|tauri|editor app|password manager|player)\b/i;

export function guessKind(facts) {
  const text = `${facts.info.description} ${facts.info.topics.join(' ')}`;
  if (CLI_WORDS.test(text) && !/\bdesktop\b/i.test(text)) return 'cli';
  if (GUI_WORDS.test(text)) return 'gui';
  return 'auto';
}

function linksBack(urls, facts) {
  const needle = `github.com/${facts.owner}/${facts.repo}`.toLowerCase();
  return urls.filter(Boolean).some((u) => String(u).toLowerCase().replace(/\.git$/, '').includes(needle));
}

function latestRelease(facts, test) {
  return facts.releases.find((r) => !r.prerelease && test(r)) || facts.releases.find(test) || null;
}

// --- strategies -------------------------------------------------------------

function releaseBinary(facts, ctx) {
  // Newest stable release with a usable asset; a prerelease only if nothing else.
  let best = null, release = null;
  for (const r of facts.releases) {
    const ranked = pickAsset(r.assets, ctx.platform, facts.repo);
    if (!ranked.length) continue;
    if (!r.prerelease) { best = ranked[0]; release = r; break; }
    if (!best) { best = ranked[0]; release = r; }
  }
  if (!best) return [];
  const fmt = best.format;
  const kindGuess = fmt === 'appimage' && guessKind(facts) !== 'cli' ? 'gui' : guessKind(facts);
  const steps = [
    { type: 'download', url: best.url, file: best.name, size: best.size, sha256: best.digest?.replace(/^sha256:/, '') || null },
  ];
  if (fmt === 'appimage') steps.push({ type: 'appimage-unpack', file: best.name });
  else if (fmt === 'raw') steps.push({ type: 'place-binary', file: best.name, name: facts.repo.toLowerCase() });
  else if (fmt === 'dmg') steps.push({ type: 'dmg-copy', file: best.name });
  else if (fmt === 'exe' || fmt === 'msi') steps.push({ type: 'place-binary', file: best.name, name: best.name });
  else steps.push({ type: 'extract', file: best.name });
  steps.push({ type: 'find-entry', hint: facts.repo, kind: kindGuess });
  return [{
    strategy: 'release-binary',
    title: `Ready-made ${platformLabel(ctx.platform)} build`,
    detail: `${best.name} from release ${release.tag}`,
    confidence: release.prerelease ? 0.75 : 0.92 + (best.score - 80) / 500,
    kind: kindGuess,
    needs: [],
    version: release.tag,
    download: best.size,
    runsInstallScripts: false,
    checksum: Boolean(best.digest),
    recipe: { strategy: 'release-binary', version: release.tag, steps, launch: { kind: kindGuess } },
  }];
}

function releaseWeb(facts) {
  const r = latestRelease(facts, (x) => webBundleCandidates(x.assets).length > 0);
  if (!r) return [];
  const lang = (facts.info.language || '').toLowerCase();
  const webby = ['javascript', 'typescript', 'html', 'vue', 'svelte'].includes(lang) || facts.info.topics.some((t) => /web|browser|pwa/.test(t));
  if (!webby) return [];
  const asset = webBundleCandidates(r.assets).sort((a, b) => b.size - a.size)[0];
  return [{
    strategy: 'release-web',
    title: 'Web app bundle, served on this computer',
    detail: `${asset.name} from release ${r.tag}`,
    confidence: 0.74,
    kind: 'static',
    needs: [],
    version: r.tag,
    download: asset.size,
    runsInstallScripts: false,
    checksum: Boolean(asset.digest),
    recipe: {
      strategy: 'release-web',
      version: r.tag,
      steps: [
        { type: 'download', url: asset.url, file: asset.name, size: asset.size, sha256: asset.digest?.replace(/^sha256:/, '') || null },
        { type: 'extract', file: asset.name },
        { type: 'find-web-root' },
      ],
      launch: { kind: 'static' },
    },
  }];
}

async function python(facts, ctx) {
  const py = readPython(facts.manifests);
  const out = [];
  const scripts = Object.keys(py.guiScripts).length ? py.guiScripts : py.scripts;
  const scriptNames = Object.keys(scripts);
  const pyReq = pythonRequest(py.requiresPython, py.pythonVersion);
  const mainScript = scriptNames.find((s) => s.toLowerCase() === facts.repo.toLowerCase()) || scriptNames[0];
  const kind = Object.keys(py.guiScripts).length ? 'gui' : 'cli';
  const needs = ctx.tools.uv ? [] : ['uv'];

  if (py.name && scriptNames.length) {
    const meta = await ctx.gh.json(`https://pypi.org/pypi/${encodeURIComponent(py.name)}/json`).catch(() => null);
    const urls = meta ? [meta.info.home_page, meta.info.project_url, ...Object.values(meta.info.project_urls || {})] : [];
    if (meta && linksBack(urls, facts)) {
      out.push({
        strategy: 'pypi',
        title: 'Python package from PyPI, in its own environment',
        detail: `${py.name} ${meta.info.version} (PyPI links back to this repo)`,
        confidence: 0.88,
        kind,
        needs,
        version: meta.info.version,
        download: null,
        runsInstallScripts: !meta.urls?.some((u) => u.packagetype === 'bdist_wheel'),
        checksum: true,
        registryLinked: true,
        recipe: {
          strategy: 'pypi',
          version: meta.info.version,
          steps: [{ type: 'uv-tool', spec: `${py.name}==${meta.info.version}`, python: pyReq }],
          launch: { kind, command: [`bin/${mainScript}`], commands: scriptNames.map((s) => `bin/${s}`) },
        },
      });
    }
    const rel = facts.releases.find((r) => !r.prerelease);
    const ref = rel?.tag || facts.ref;
    out.push({
      strategy: 'python-git',
      title: 'Build the Python package from source',
      detail: `${py.name} at ${ref}`,
      confidence: 0.62,
      kind,
      needs,
      version: ref,
      download: null,
      runsInstallScripts: true,
      checksum: false,
      recipe: {
        strategy: 'python-git',
        version: ref,
        steps: [{ type: 'uv-tool', spec: `git+https://github.com/${facts.owner}/${facts.repo}@${ref}`, python: pyReq }],
        launch: { kind, command: [`bin/${mainScript}`], commands: scriptNames.map((s) => `bin/${s}`) },
      },
    });
  }

  const app = detectPyApp(facts.manifests);
  if (app && (py.requirements || py.buildable)) {
    const mod = app.file.replace(/\.py$/, '');
    const cmd = {
      streamlit: ['python', '-m', 'streamlit', 'run', app.file, '--server.port', '{port}', '--server.address', '127.0.0.1', '--server.headless', 'true', '--browser.gatherUsageStats', 'false'],
      gradio: ['python', app.file],
      fastapi: ['python', '-m', 'uvicorn', `${mod}:${app.appVar || 'app'}`, '--host', '127.0.0.1', '--port', '{port}'],
      flask: ['python', '-m', 'flask', '--app', mod, 'run', '--host', '127.0.0.1', '--port', '{port}'],
    }[app.framework];
    const env = app.framework === 'gradio' ? { GRADIO_SERVER_PORT: '{port}', GRADIO_SERVER_NAME: '127.0.0.1', GRADIO_ANALYTICS_ENABLED: 'False' } : {};
    const extra = app.framework === 'fastapi' ? ['uvicorn'] : [];
    out.push({
      strategy: 'python-app',
      title: `${app.framework[0].toUpperCase() + app.framework.slice(1)} web app, run locally`,
      detail: `${app.file} with ${py.requirements ? 'requirements.txt' : 'pyproject.toml'}`,
      confidence: 0.55,
      kind: 'web',
      needs,
      version: facts.ref,
      download: null,
      runsInstallScripts: true,
      checksum: false,
      recipe: {
        strategy: 'python-app',
        version: facts.ref,
        steps: [
          { type: 'source', url: sourceTarballUrl(facts), file: 'source.tar.gz' },
          { type: 'uv-venv', python: pyReq },
          { type: 'uv-pip', requirements: py.requirements ? 'requirements.txt' : null, editable: !py.requirements, extra },
        ],
        launch: { kind: 'web', command: cmd, cwd: 'src', env, python: true },
      },
    });
  }
  return out;
}

async function node(facts, ctx) {
  const pkg = readPackageJson(facts.manifests);
  if (!pkg || pkg.private) return [];
  const out = [];
  const bins = npmBins(pkg);
  const needs = ctx.tools.npm ? [] : ['node'];
  if (pkg.name && bins.length) {
    const meta = await ctx.gh.json(`https://registry.npmjs.org/${pkg.name.replace('/', '%2F')}`).catch(() => null);
    const latest = meta?.['dist-tags']?.latest;
    const repoUrl = typeof meta?.repository === 'string' ? meta.repository : meta?.repository?.url;
    if (latest && linksBack([repoUrl, meta?.homepage, meta?.bugs?.url], facts)) {
      const hasInstallScript = Boolean(meta.versions?.[latest]?.scripts?.postinstall || meta.versions?.[latest]?.scripts?.install);
      out.push({
        strategy: 'npm',
        title: 'Node package from npm, in its own folder',
        detail: `${pkg.name}@${latest} (npm links back to this repo)`,
        confidence: 0.84,
        kind: 'cli',
        needs,
        version: latest,
        download: meta.versions?.[latest]?.dist?.unpackedSize || null,
        runsInstallScripts: hasInstallScript,
        checksum: true,
        registryLinked: true,
        recipe: {
          strategy: 'npm',
          version: latest,
          steps: [{ type: 'npm-install', spec: `${pkg.name}@${latest}` }],
          launch: { kind: 'cli', command: [`bin/${bins[0]}`], commands: bins.map((b) => `bin/${b}`) },
        },
      });
    }
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const server = ['express', 'next', 'fastify', 'koa', 'nuxt', '@sveltejs/kit', 'hono', 'vite'].find((d) => deps[d]);
  if (pkg.scripts?.start && server && !deps.electron) {
    out.push({
      strategy: 'node-app',
      title: 'Node web app, built and run locally',
      detail: `npm start (${server})`,
      confidence: 0.42,
      kind: 'web',
      needs,
      version: facts.ref,
      download: null,
      runsInstallScripts: true,
      checksum: false,
      recipe: {
        strategy: 'node-app',
        version: facts.ref,
        steps: [
          { type: 'source', url: sourceTarballUrl(facts), file: 'source.tar.gz' },
          { type: 'npm-ci' },
          ...(pkg.scripts.build ? [{ type: 'npm-run', script: 'build' }] : []),
        ],
        launch: { kind: 'web', command: ['npm', 'start'], cwd: 'src', env: { PORT: '{port}', HOST: '127.0.0.1' }, node: true },
      },
    });
  }
  return out;
}

function containerReadme(facts, ctx) {
  const runs = parseDockerRuns(facts.readme);
  const tokens = [facts.repo, facts.owner].map((s) => s.toLowerCase().replace(/[-_.]/g, ''));
  // Images the README builds itself ("docker build -t name") cannot be pulled, and a
  // bare name like "cyberchef" would resolve to someone else's Docker Hub image.
  const built = new Set([...String(facts.readme).matchAll(/(?:docker|podman)\s+build\b[^\n]*?(?:-t|--tag)[ =]([\w./:-]+)/g)].map((m) => m[1].split(':')[0]));
  const scored = runs
    .filter((r) => r.image.split(':')[0].includes('/') && !built.has(r.image.split(':')[0]))
    .filter((r) => r.ports.length && !r.privileged && r.network !== 'host')
    .map((r) => {
      const img = r.image.toLowerCase().replace(/[-_.]/g, '');
      return { r, related: tokens.some((t) => t.length > 2 && img.includes(t)) };
    })
    .filter((x) => x.related);
  if (!scored.length) return [];
  const { r } = scored[0];
  const engine = ctx.tools.podman ? 'podman' : ctx.tools.docker ? 'docker' : null;
  const primary = r.ports.find((p) => [80, 8080, 3000, 8000, 5000, 3001, 8443].includes(p.container)) || r.ports[0];
  return [{
    strategy: 'container',
    title: 'Container image from the README, run on this computer',
    detail: `${r.image} on container port ${primary.container}`,
    confidence: r.needsGpu ? 0.45 : 0.68,
    kind: 'web',
    needs: engine ? [] : ['podman'],
    version: r.image.split(':')[1] || 'latest',
    download: null,
    runsInstallScripts: false,
    checksum: true,
    recipe: {
      strategy: 'container',
      version: r.image.split(':')[1] || 'latest',
      steps: [{ type: 'container-pull', image: r.image }],
      launch: {
        kind: 'web',
        container: {
          image: r.image,
          port: primary.container,
          volumes: r.volumes.filter((v) => v.container.startsWith('/') && !v.host.startsWith('/var/run') && !v.host.includes('docker.sock'))
            .map((v, i) => ({ name: `vol${i}`, container: v.container })),
          env: r.env,
          args: r.args,
          gpu: r.needsGpu,
        },
      },
      source: r.raw,
    },
  }];
}

function containerBuild(facts, ctx) {
  if (!facts.manifests.Dockerfile) return [];
  const expose = facts.manifests.Dockerfile.match(/^\s*EXPOSE\s+(\d+)/mi);
  if (!expose) return [];
  const engine = ctx.tools.podman ? 'podman' : ctx.tools.docker ? 'docker' : null;
  const image = `localhost/aas-${facts.id.replace('/', '-')}:latest`;
  return [{
    strategy: 'container-build',
    title: 'Build the container from its Dockerfile',
    detail: `Dockerfile, port ${expose[1]}`,
    confidence: 0.4,
    kind: 'web',
    needs: engine ? [] : ['podman'],
    version: facts.ref,
    download: null,
    runsInstallScripts: true,
    checksum: false,
    recipe: {
      strategy: 'container-build',
      version: facts.ref,
      steps: [
        { type: 'source', url: sourceTarballUrl(facts), file: 'source.tar.gz' },
        { type: 'container-build', image },
      ],
      launch: { kind: 'web', container: { image, port: Number(expose[1]), volumes: [], env: {}, args: [] } },
    },
  }];
}

function staticSite(facts) {
  const hasIndex = facts.files.some((f) => f.name.toLowerCase() === 'index.html');
  if (!hasIndex || facts.manifests['package.json']) return [];
  return [{
    strategy: 'static-site',
    title: 'Static web app, served on this computer',
    detail: 'index.html at the top of the repo',
    confidence: 0.5,
    kind: 'static',
    needs: [],
    version: facts.ref,
    download: null,
    runsInstallScripts: false,
    checksum: false,
    recipe: {
      strategy: 'static-site',
      version: facts.ref,
      steps: [{ type: 'source', url: sourceTarballUrl(facts), file: 'source.tar.gz' }],
      launch: { kind: 'static', root: 'src' },
    },
  }];
}

async function cargo(facts, ctx) {
  const c = readCargo(facts.manifests);
  if (!c?.name) return [];
  const crate = await ctx.gh.json(`https://crates.io/api/v1/crates/${encodeURIComponent(c.name)}`).catch(() => null);
  const onCrates = crate?.crate && linksBack([crate.crate.repository, crate.crate.homepage], facts);
  // binaries under src/bin/ are invisible from Cargo.toml alone; crates.io lists them
  if (!c.bins.length && onCrates) c.bins = crate.versions?.[0]?.bin_names || [];
  if (!c.bins.length) return [];
  const rel = facts.releases.find((r) => !r.prerelease);
  return [{
    strategy: 'cargo',
    title: onCrates ? 'Build from crates.io with Rust' : 'Build from source with Rust',
    detail: onCrates ? `${c.name} ${crate.crate.max_stable_version || crate.crate.max_version}` : `${c.name} at ${rel?.tag || facts.ref}`,
    confidence: onCrates ? 0.5 : 0.4,
    kind: guessKind(facts) === 'gui' ? 'gui' : 'cli',
    needs: ctx.tools.cargo ? [] : ['cargo'],
    version: onCrates ? (crate.crate.max_stable_version || crate.crate.max_version) : (rel?.tag || facts.ref),
    download: null,
    runsInstallScripts: true,
    checksum: Boolean(onCrates),
    registryLinked: Boolean(onCrates),
    recipe: {
      strategy: 'cargo',
      version: onCrates ? (crate.crate.max_stable_version || crate.crate.max_version) : (rel?.tag || facts.ref),
      steps: [onCrates
        ? { type: 'cargo-install', crate: c.name }
        : { type: 'cargo-install', git: `https://github.com/${facts.owner}/${facts.repo}`, tag: rel?.tag || null }],
      launch: { kind: guessKind(facts) === 'gui' ? 'gui' : 'cli', command: [`bin/${c.bins[0]}`], commands: c.bins.map((b) => `bin/${b}`) },
    },
  }];
}

function golang(facts, ctx) {
  const g = readGoModule(facts.manifests);
  if (!g?.rootMain) return [];
  const rel = facts.releases.find((r) => !r.prerelease);
  const name = g.module.split('/').pop();
  return [{
    strategy: 'go',
    title: 'Build from source with Go',
    detail: `${g.module}@${rel?.tag || 'latest'}`,
    confidence: 0.4,
    kind: 'cli',
    needs: ctx.tools.go ? [] : ['go'],
    version: rel?.tag || 'latest',
    download: null,
    runsInstallScripts: false,
    checksum: true,
    recipe: {
      strategy: 'go',
      version: rel?.tag || 'latest',
      steps: [{ type: 'go-install', module: `${g.module}@${rel?.tag || 'latest'}` }],
      launch: { kind: 'cli', command: [`bin/${name}`] },
    },
  }];
}

const STRATEGIES = [releaseBinary, releaseWeb, python, node, containerReadme, containerBuild, staticSite, cargo, golang];

export async function planCandidates(facts, ctx) {
  ctx = { platform: currentPlatform(), ...ctx };
  const lists = await Promise.all(STRATEGIES.map(async (s) => {
    try { return await s(facts, ctx); } catch (err) { return [{ strategy: s.name, error: err.message, confidence: 0 }]; }
  }));
  const all = lists.flat().filter((c) => !c.error);
  if (ctx.override) all.unshift({ ...ctx.override, confidence: 1, shared: true });
  for (const c of all) {
    c.available = c.needs.every((n) => n === 'uv' || n === 'node' || ctx.tools[n]);
    c.reason = c.available ? null : `Needs ${c.needs.filter((n) => !ctx.tools[n]).join(', ')} on this computer`;
    c.recipe.repo = facts.id;
    c.recipe.schema = 1;
    c.recipe.title = c.title;
  }
  return all.sort((a, b) => (b.available - a.available) || (b.confidence - a.confidence));
}
