// Small readers for the manifest files a probe brings back. They only need the
// few fields the strategies use, so they stay forgiving instead of complete.

// Enough TOML for pyproject.toml / Cargo.toml: tables, key = "string",
// key = number/bool, and single- or multi-line string arrays.
export function parseTomlLite(text) {
  const out = {};
  let table = out;
  let tableName = '';
  const lines = String(text).split(/\r?\n/);
  const arrays = [];   // [[bin]] style array tables
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^\s+/, '');
    if (!line || line.startsWith('#')) continue;
    let m = line.match(/^\[\[\s*([^\]]+?)\s*\]\]/);
    if (m) {
      tableName = m[1];
      const parent = getPath(out, tableName.split('.').slice(0, -1));
      const key = tableName.split('.').pop();
      parent[key] = Array.isArray(parent[key]) ? parent[key] : [];
      table = {};
      parent[key].push(table);
      arrays.push(tableName);
      continue;
    }
    m = line.match(/^\[\s*([^\]]+?)\s*\]/);
    if (m) {
      tableName = m[1];
      table = getPath(out, splitKey(tableName));
      continue;
    }
    m = line.match(/^("[^"]+"|'[^']+'|[\w.-]+)\s*=\s*(.*)$/);
    if (!m) continue;
    const keyParts = splitKey(m[1]);
    let raw = m[2].trim();
    if (raw.startsWith('[') && !balanced(raw)) {
      while (i + 1 < lines.length && !balanced(raw)) raw += ' ' + lines[++i].trim();
    }
    if (raw.startsWith('"""') || raw.startsWith("'''")) {
      const q = raw.slice(0, 3);
      let body = raw.slice(3);
      while (!body.includes(q) && i + 1 < lines.length) body += '\n' + lines[++i];
      raw = JSON.stringify(body.slice(0, body.indexOf(q)));
    }
    const target = getPath(table, keyParts.slice(0, -1));
    target[keyParts.at(-1)] = tomlValue(raw);
  }
  return out;
}

function splitKey(k) {
  return k.match(/"[^"]*"|'[^']*'|[^.]+/g).map((p) => p.trim().replace(/^["']|["']$/g, ''));
}

function getPath(obj, parts) {
  let t = obj;
  for (const p of parts) {
    if (t[p] == null || typeof t[p] !== 'object') t[p] = {};
    t = Array.isArray(t[p]) ? t[p].at(-1) : t[p];
  }
  return t;
}

function balanced(s) {
  let depth = 0, q = null;
  for (const ch of s) {
    if (q) { if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") q = ch;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return depth <= 0;
}

function tomlValue(raw) {
  raw = raw.replace(/\s+#.*$/, '').trim();
  if (/^".*"$/.test(raw)) { try { return JSON.parse(raw); } catch { return raw.slice(1, -1); } }
  if (/^'.*'$/.test(raw)) return raw.slice(1, -1);
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (raw.startsWith('[')) {
    return [...raw.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]);
  }
  if (raw.startsWith('{')) {
    const o = {};
    for (const x of raw.slice(1, -1).matchAll(/("[^"]+"|[\w.-]+)\s*=\s*("[^"]*"|'[^']*'|[^,}]+)/g)) {
      o[x[1].replace(/"/g, '')] = tomlValue(x[2]);
    }
    return o;
  }
  return raw;
}

export function readPython(manifests) {
  const res = { name: null, scripts: {}, guiScripts: {}, requiresPython: null, buildable: false, deps: [] };
  if (manifests['pyproject.toml']) {
    const t = parseTomlLite(manifests['pyproject.toml']);
    const p = t.project || {};
    const poetry = t.tool?.poetry || {};
    res.name = p.name || poetry.name || null;
    Object.assign(res.scripts, poetry.scripts || {}, p.scripts || {});
    Object.assign(res.guiScripts, p['gui-scripts'] || {});
    res.requiresPython = p['requires-python'] || poetry.dependencies?.python || null;
    res.deps = Array.isArray(p.dependencies) ? p.dependencies : Object.keys(poetry.dependencies || {});
    res.buildable = Boolean(t['build-system'] || p.name || poetry.name);
    for (const [k, v] of Object.entries(res.scripts)) if (typeof v !== 'string') delete res.scripts[k];
  }
  if (manifests['setup.cfg']) {
    const cfg = manifests['setup.cfg'];
    res.name ||= cfg.match(/^\s*name\s*=\s*([\w.-]+)/m)?.[1] || null;
    const block = cfg.match(/console_scripts\s*=\s*\n((?:[ \t]+.+\n?)+)/);
    if (block) for (const m of block[1].matchAll(/^\s+([\w.-]+)\s*=\s*([\w.:]+)/gm)) res.scripts[m[1]] ||= m[2];
    res.buildable = true;
  }
  if (manifests['setup.py']) {
    const py = manifests['setup.py'];
    res.name ||= py.match(/\bname\s*=\s*['"]([\w.-]+)['"]/)?.[1] || null;
    for (const m of py.matchAll(/['"]\s*([\w.-]+)\s*=\s*([\w.]+:[\w.]+)\s*['"]/g)) res.scripts[m[1]] ||= m[2];
    res.buildable = true;
  }
  if (manifests['requirements.txt']) {
    res.requirements = manifests['requirements.txt'].split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  }
  if (manifests['.python-version']) res.pythonVersion = manifests['.python-version'].trim().split(/\s/)[0];
  return res;
}

// "3.9+" style ranges → a uv --python request; null lets uv choose.
export function pythonRequest(requiresPython, pinned) {
  if (pinned && /^\d+\.\d+/.test(pinned)) return pinned.match(/^\d+\.\d+/)[0];
  if (!requiresPython) return null;
  const upper = requiresPython.match(/<\s*3\.(\d+)/);
  if (upper) return `3.${Math.max(8, Number(upper[1]) - 1)}`;
  return null;
}

const PY_FRAMEWORKS = [
  ['streamlit', /^\s*import\s+streamlit|^\s*from\s+streamlit/m],
  ['gradio', /^\s*import\s+gradio|^\s*from\s+gradio/m],
  ['fastapi', /\bFastAPI\s*\(/],
  ['flask', /\bFlask\s*\(\s*__name__/],
];

export function detectPyApp(manifests) {
  for (const [file, text] of Object.entries(manifests)) {
    if (!file.endsWith('.py') || file === 'setup.py') continue;
    for (const [framework, re] of PY_FRAMEWORKS) {
      if (!re.test(text)) continue;
      const appVar = framework === 'fastapi' ? text.match(/(\w+)\s*=\s*FastAPI\s*\(/)?.[1]
        : framework === 'flask' ? text.match(/(\w+)\s*=\s*Flask\s*\(/)?.[1] : null;
      return { file, framework, appVar };
    }
  }
  return null;
}

export function readPackageJson(manifests) {
  try { return manifests['package.json'] ? JSON.parse(manifests['package.json']) : null; } catch { return null; }
}

export function npmBins(pkg) {
  if (!pkg?.bin) return [];
  if (typeof pkg.bin === 'string') return [pkg.name.replace(/^@[^/]+\//, '')];
  return Object.keys(pkg.bin);
}

export function readCargo(manifests) {
  if (!manifests['Cargo.toml']) return null;
  const t = parseTomlLite(manifests['Cargo.toml']);
  if (!t.package?.name) return { workspace: Boolean(t.workspace), name: null, bins: [] };
  const bins = Array.isArray(t.bin) ? t.bin.map((b) => b.name).filter(Boolean) : [];
  if (!bins.length && manifests['src/main.rs']) bins.push(t.package.name);
  return { name: t.package.name, bins, workspace: Boolean(t.workspace) };
}

export function readGoModule(manifests) {
  const m = manifests['go.mod']?.match(/^module\s+(\S+)/m);
  return m ? { module: m[1], rootMain: Boolean(manifests['main.go']?.match(/^package\s+main\b/m)) } : null;
}

// `docker run …` lines in a README, joined across "\" continuations.
export function parseDockerRuns(readme) {
  if (!readme) return [];
  const joined = readme.replace(/\\\r?\n\s*/g, ' ');
  const out = [];
  for (const m of joined.matchAll(/(?:^|\n)\s*(?:\$\s*)?(?:sudo\s+)?(?:docker|podman)\s+run\s+([^\n`]+)/g)) {
    const spec = parseRunArgs(shellSplit(m[1]));
    if (spec) out.push({ ...spec, raw: m[0].trim() });
  }
  return out;
}

const RUN_FLAGS_WITH_VALUE = new Set([
  '-p', '--publish', '-v', '--volume', '-e', '--env', '--name', '--restart', '--network', '--net', '-w', '--workdir',
  '--user', '-u', '--hostname', '-h', '--add-host', '--env-file', '--mount', '--label', '-l', '--memory', '-m',
  '--cpus', '--shm-size', '--device', '--entrypoint', '--log-opt', '--pull', '--platform', '--security-opt',
  '--cap-add', '--cap-drop', '--ulimit', '--stop-signal', '--health-cmd', '--gpus', '--tmpfs', '--ipc', '--pid',
]);

function parseRunArgs(args) {
  const spec = { image: null, ports: [], volumes: [], env: {}, args: [], needsGpu: false, privileged: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!spec.image) {
      if (a.startsWith('-')) {
        let [flag, val] = a.includes('=') && a.startsWith('--') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, null];
        if (RUN_FLAGS_WITH_VALUE.has(flag) && val == null) val = args[++i];
        if (flag === '-p' || flag === '--publish') {
          // [ip:][hostPort:]containerPort[/proto]
          const [body, proto] = String(val).split('/');
          const parts = body.split(':');
          const container = Number(parts.at(-1));
          const host = parts.length >= 2 ? Number(parts.at(-2)) : container;
          if (Number.isInteger(container) && proto !== 'udp') spec.ports.push({ host: host || container, container });
        } else if (flag === '-v' || flag === '--volume') {
          const parts = String(val).split(':');
          if (parts.length >= 2) spec.volumes.push({ host: parts[0], container: parts[1] });
        } else if (flag === '-e' || flag === '--env') {
          const [k, ...rest] = String(val).split('=');
          if (rest.length) spec.env[k] = rest.join('=');
        } else if (flag === '--gpus') spec.needsGpu = true;
        else if (flag === '--privileged') spec.privileged = true;
        else if (flag === '--network' || flag === '--net') spec.network = val;
        continue;
      }
      if (/[<>{}$]/.test(a)) return null;          // a template, not a real image
      spec.image = a;
    } else {
      if (/^[|&;>]/.test(a)) break;
      spec.args.push(a);
    }
  }
  return spec.image ? spec : null;
}

export function shellSplit(s) {
  const out = [];
  let cur = '', q = null, any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") { q = ch; any = true; }
    else if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; }
    else if (ch === '#' && !cur) break;
    else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}
