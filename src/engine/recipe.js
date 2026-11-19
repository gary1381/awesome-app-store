// Recipes are lists of typed steps. There is no free-form shell step: each type
// has fixed inputs, so a plan can be checked, described in plain words, and kept
// inside the app's own folder.

const HOSTS = /^https:\/\/(github\.com|codeload\.github\.com|[\w-]+\.githubusercontent\.com)\//;

const STEP_FIELDS = {
  download: ['url', 'file'],
  source: ['url', 'file'],
  extract: ['file'],
  'appimage-unpack': ['file'],
  'place-binary': ['file', 'name'],
  'dmg-copy': ['file'],
  'find-entry': [],
  'find-web-root': [],
  'uv-tool': ['spec'],
  'uv-venv': [],
  'uv-pip': [],
  'npm-install': ['spec'],
  'npm-ci': [],
  'npm-run': ['script'],
  'container-pull': ['image'],
  'container-build': ['image'],
  'cargo-install': [],
  'go-install': ['module'],
  'find-system': ['names'],
};

const LAUNCH_KINDS = new Set(['cli', 'gui', 'web', 'static', 'auto']);

// pinned: a recipe from the signed curated catalog. Its downloads may come
// from any https host, because each one carries a fixed sha256.
export function validateRecipe(r, { pinned = false } = {}) {
  const errors = [];
  if (!r || typeof r !== 'object') return ['Recipe is not an object'];
  if (r.schema !== 1) errors.push('Unknown recipe schema');
  if (!/^[\w.-]+\/[\w.-]+$/.test(r.repo || '')) errors.push('Recipe has no repo');
  if (!Array.isArray(r.steps) || !r.steps.length) errors.push('Recipe has no steps');
  for (const [i, s] of (r.steps || []).entries()) {
    const need = STEP_FIELDS[s?.type];
    if (!need) { errors.push(`Step ${i + 1}: unknown type "${s?.type}"`); continue; }
    for (const f of need) if (s[f] == null || s[f] === '') errors.push(`Step ${i + 1} (${s.type}): missing ${f}`);
    if (s.type === 'download' && pinned) {
      if (!/^https:\/\/[\w.-]+(:\d+)?\//.test(s.url)) errors.push(`Step ${i + 1}: pinned downloads must use https`);
      if (!/^[0-9a-f]{64}$/.test(s.sha256 || '')) errors.push(`Step ${i + 1}: pinned downloads need a sha256`);
    } else if ((s.type === 'download' || s.type === 'source') && !HOSTS.test(s.url)) errors.push(`Step ${i + 1}: downloads only from GitHub`);
    if (s.entry != null && (typeof s.entry !== 'string' || path_escapes(s.entry))) errors.push(`Step ${i + 1}: entry must stay inside the app folder`);
    if (s.file && /[\\/]|^\.\.?$/.test(s.file)) errors.push(`Step ${i + 1}: file name must not contain a path`);
    if (s.image && !/^[\w./:@-]+$/.test(s.image)) errors.push(`Step ${i + 1}: odd image name`);
    if (s.spec && /[\s;&|`$]/.test(s.spec)) errors.push(`Step ${i + 1}: odd package spec`);
    if (s.type === 'find-system') {
      if (!Array.isArray(s.names) || !s.names.length || s.names.some((n) => typeof n !== 'string' || !/^[\w.+-]+$/.test(n))) errors.push(`Step ${i + 1}: program names must be plain names`);
      if (s.paths != null && (!pinned || !Array.isArray(s.paths) || s.paths.some((p) => typeof p !== 'string' || !/^([\\/]|[a-zA-Z]:[\\/])/.test(p) || p.split(/[\\/]/).includes('..')))) errors.push(`Step ${i + 1}: extra program paths must be absolute, and only in a pinned recipe`);
    }
  }
  if (!LAUNCH_KINDS.has(r.launch?.kind)) errors.push('Recipe has no launch kind');
  for (const c of [...(r.launch?.command || []).slice(0, 1), ...(r.launch?.commands || [])]) {
    if (typeof c !== 'string' || c.includes('..')) errors.push('Launch command leaves the app folder');
  }
  return errors;
}

function path_escapes(p) {
  return /^([\\/]|[a-zA-Z]:)/.test(p) || p.split(/[\\/]/).includes('..');
}

const mb = (n) => (n == null ? '' : n < 1e6 ? ` (${Math.max(1, Math.round(n / 1e3))} KB)` : ` (${(n / 1e6).toFixed(1)} MB)`);

export function describeStep(s) {
  switch (s.type) {
    case 'download': {
      const host = (() => { try { return new URL(s.url).hostname; } catch { return 'the web'; } })();
      const gh = /(^|\.)github(usercontent)?\.com$/.test(host);
      return `Download ${s.file}${mb(s.size)} from ${gh ? 'GitHub' : host}${s.sha256 ? `, and check it against ${gh && !s.pinned ? 'GitHub\'s' : 'the catalog\'s'} sha256` : ''}`;
    }
    case 'source': return 'Download the source code from GitHub';
    case 'extract': return `Unpack ${s.file}`;
    case 'appimage-unpack': return `Unpack the AppImage so it runs without FUSE`;
    case 'place-binary': return `Keep ${s.file} as the program`;
    case 'dmg-copy': return `Copy the app out of ${s.file}`;
    case 'find-entry': return 'Find the program to start';
    case 'find-web-root': return 'Find the web page to open';
    case 'uv-tool': return `Install Python package ${s.spec} into its own environment with uv${s.python ? ` (Python ${s.python})` : ''}`;
    case 'uv-venv': return `Create a private Python environment${s.python ? ` (Python ${s.python})` : ''}`;
    case 'uv-pip': return s.requirements ? `Install the libraries listed in ${s.requirements}` : 'Install the project and its libraries';
    case 'npm-install': return `Install Node package ${s.spec} into the app folder`;
    case 'npm-ci': return 'Install the Node libraries the project needs';
    case 'npm-run': return `Run the project's "${s.script}" script`;
    case 'container-pull': return `Download container image ${s.image}`;
    case 'container-build': return 'Build a container image from the Dockerfile';
    case 'cargo-install': return s.crate ? `Build ${s.crate} from crates.io with Rust (2 cores)` : 'Build from source with Rust (2 cores)';
    case 'go-install': return `Build ${s.module} with Go (2 cores)`;
    case 'find-system': return `Use ${s.label || s.names[0]} that is already on this computer`;
    default: return s.type;
  }
}

export function describeLaunch(launch) {
  switch (launch.kind) {
    case 'cli': return 'Use it in CLI Studio: a form built from its --help, or a terminal';
    case 'gui': return 'Open it as a desktop program';
    case 'web': return launch.container ? 'Start the container on a free local port and open it in an app window' : 'Start it on a free local port and open it in an app window';
    case 'static': return 'Serve it on this computer and open it in an app window';
    default: return 'Decide after install from what the download contains';
  }
}
