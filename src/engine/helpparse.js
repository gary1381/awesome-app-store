// --help text → a form schema for CLI Studio.
// Handles the common layouts: clap (Rust), argparse and click (Python), cobra
// (Go), GNU getopt, and hand-written ones like fzf's.

const SECTION = /^\s{0,3}([A-Za-z][A-Za-z0-9 /&()_-]{1,48}):\s*$/;
const UPPER_SECTION = /^([A-Z][A-Z0-9 /&_-]{2,48}):?\s*$/;
const VALUE = String.raw`(?:<[^>]+>|\[=?[^\]]+\]|\{[^}]+\}|[A-Z][A-Z0-9_-]*(?:\.\.\.)?|string|strings|stringArray|stringSlice|int|int32|int64|uint|float|float32|float64|duration|bool|TEXT|INTEGER|FLOAT|PATH|FILENAME|DIRECTORY|CHOICE)`;
const FLAG_RE = new RegExp(String.raw`(-{1,2}[A-Za-z0-9?][\w.-]*)(\[?=?${VALUE}\]?|[= ]${VALUE})?`, 'g');

export function parseHelp(text, { command = '' } = {}) {
  const clean = stripAnsi(String(text)).replace(/\t/g, '    ');
  const lines = clean.split(/\r?\n/);
  const out = { command, usage: '', description: '', options: [], positionals: [], commands: [] };
  let section = '';
  let current = null;        // the item continuation lines belong to
  let currentIndent = 0;
  const desc = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;      // blank lines inside a long description keep it open
    const indent = line.match(/^\s*/)[0].length;

    const usage = line.match(/^\s*usage:\s*(.*)$/i);
    if (usage) {
      let u = usage[1].trim();
      while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !/^\s*-/.test(lines[i + 1]) && !u) u = lines[++i].trim();
      while (i + 1 < lines.length && u && /^\s{6,}\S/.test(lines[i + 1]) && !/^\s*-/.test(lines[i + 1])) u += ' ' + lines[++i].trim();
      out.usage ||= u;
      section = 'usage';
      current = null;
      continue;
    }

    const sec = (indent <= 3 && (line.trim().match(SECTION) || line.trim().match(UPPER_SECTION)));
    if (sec && !/^\s*-/.test(line)) {
      section = sec[1].trim().toLowerCase();
      current = null;
      continue;
    }

    // continuation of the previous option's description
    if (current && indent > currentIndent && !/^\s*-{1,2}\w/.test(line)) {
      current.description = (current.description + ' ' + line.trim()).trim();
      continue;
    }

    if (/^\s+-{1,2}[A-Za-z0-9?]/.test(line)) {
      const opt = parseOptionLine(line);
      if (opt) {
        opt.group = section && section !== 'usage' ? titleCase(section) : 'Options';
        out.options.push(opt);
        current = opt;
        currentIndent = indent;
        continue;
      }
      if (current && indent > currentIndent) {         // "--flag=x')." quoted inside a description
        current.description = (current.description + ' ' + line.trim()).trim();
        continue;
      }
    }

    if (isCommandSection(section)) {
      const m = line.match(/^\s+([a-z][\w:-]*)(?:,\s*[\w-]+)*\s{2,}(.*)$/) || line.match(/^\s+([a-z][\w:-]*)\s*$/);
      if (m && !['help'].includes(m[1])) {
        out.commands.push({ name: m[1], description: (m[2] || '').trim() });
        current = out.commands.at(-1);
        currentIndent = indent;
        continue;
      }
    }

    if (isArgSection(section)) {
      const m = line.match(/^\s+(<[^>]+>|\[[^\]]+\]|[A-Z][A-Z0-9_-]*|[a-z][\w-]*)(\.\.\.)?(?:\s{2,}(.*))?$/);
      if (m) {
        const p = positional(m[1], Boolean(m[2]) || /\.\.\.$/.test(m[1]), (m[3] || '').trim());
        if (!out.positionals.some((x) => x.name === p.name)) out.positionals.push(p);
        current = p;
        currentIndent = indent;
        continue;
      }
    }

    if (!section && !out.usage && out.options.length === 0) desc.push(line.trim());
    current = null;
  }

  for (const o of out.options) finishOption(o);    // choices/defaults often sit in continuation lines
  out.description = desc.slice(0, 6).join(' ').slice(0, 500);
  if (!out.positionals.length && out.usage) out.positionals = positionalsFromUsage(out.usage, command);
  for (const p of out.positionals) p.type ||= valueType(p.name, p.description);
  dedupe(out);
  return out;
}

function parseOptionLine(line) {
  const body = line.trim();
  // spec ends at the first run of 2+ spaces (or the end); "-x, --long VALUE  description"
  const split = body.match(/^(.*?)(?:\s{2,}|\s+(?=[A-Z(][a-z])|$)(.*)$/);
  let spec = split[1], description = split[2] || '';
  if (!spec.startsWith('-') || /['"()`]|[^.]\.$|;$/.test(spec)) return null;   // prose that mentions a flag ("--x..." is fine)
  const flags = [];
  let valueName = null, optionalValue = false;
  let repeatable = false;
  for (const m of spec.matchAll(FLAG_RE)) {
    if (m[1].endsWith('...')) repeatable = true;
    flags.push(m[1].replace(/\.+$/, ''));
    if (m[2]) {
      let v = m[2].replace(/^[= ]/, '');
      if (v.startsWith('[')) { optionalValue = true; v = v.replace(/^\[=?|\]$/g, ''); }
      valueName ||= v.replace(/^<|>$/g, '');
    }
  }
  if (!flags.length) return null;
  // text after the flags on the spec side ("--color WHEN" is handled; leftovers become description)
  // bracketed tails like "[,..]" or "[%]" are syntax, not words
  const leftover = spec.replace(FLAG_RE, '').replace(/\[[^\]]*\]/g, ' ').replace(/[,|~+%-]/g, ' ').trim();
  if (leftover && /[a-z]{3}/i.test(leftover)) description = (leftover + ' ' + description).trim();

  const short = flags.find((f) => /^-[^-]/.test(f)) || null;
  const long = flags.find((f) => f.startsWith('--')) || null;
  const opt = {
    flags, short, long, takesValue: Boolean(valueName), optionalValue, valueName, repeatable,
    description: description.trim(), choices: [], default: null, type: 'flag',
  };
  if (/^\{.+\}$/.test(valueName || '')) opt.choices = valueName.slice(1, -1).split(',').map((s) => s.trim());
  else if (/^\[?[\w-]+(\|[\w-]+)+\]?$/.test(valueName || '')) opt.choices = valueName.replace(/[[\]]/g, '').split('|');
  return opt;
}

export function finishOption(opt) {
  const d = opt.description;
  // "Possible values: * unicode (…) * caret (…)": bullets have a space after "*", unlike "*auto*"
  const bullets = d.match(/possible values:\s*((?:\*\s+[\w.-]+[^*]*)+)/i);
  if (bullets && !opt.choices.length) opt.choices = [...bullets[1].matchAll(/\*\s+([\w.-]+)/g)].map((m) => m[1]);
  const starred = d.match(/possible values?:[^.]*?\*([\w-]+)\*/i);
  if (starred && opt.default == null) opt.default = starred[1];
  const plain = d.replace(/\*([\w-]+)\*/g, '$1');
  const pv = plain.match(/\[possible values:\s*([^\]]+)\]/i) || plain.match(/possible values?:\s*([\w-]+(?:,\s*[\w-]+)+)/i);
  if (pv && !opt.choices.length) opt.choices = pv[1].split(',').map((s) => s.trim().replace(/\*$/, '').replace(/^\*/, '')).filter(Boolean);
  const bar = d.match(/\[([\w-]+(?:\|[\w-]+)+)\]/);
  if (bar && !opt.choices.length && opt.takesValue) opt.choices = bar[1].split('|');
  const paren = d.match(/\((\*?[\w-]+\*?(?:,\s*\*?[\w-]+\*?)+)\)/);
  if (paren && !opt.choices.length && opt.takesValue) {
    opt.choices = paren[1].split(',').map((s) => s.trim().replace(/\*/g, ''));
    const star = paren[1].match(/\*([\w-]+)\*/);
    if (star) opt.default = star[1];
  }
  const def = d.match(/\[default:\s*([^\]]+)\]/i) || d.match(/\(default:?\s*(?:is\s*)?["']?([^)"']+)["']?\)/i) || d.match(/\bdefault(?:s to| is|:)\s*["']?([\w./:-]+)/i);
  if (def && opt.default == null) opt.default = def[1].trim().replace(/^["']|["']$/g, '');
  opt.type = !opt.takesValue ? 'flag' : opt.choices.length ? 'choice' : valueType(opt.valueName, d);
  opt.description = d.replace(/\s*\[(possible values|default):[^\]]*\]/gi, '').trim();
  return opt;
}

function valueType(name = '', description = '') {
  const n = String(name).replace(/[<>[\].]/g, '').toUpperCase();
  if (/^(DIR|DIRECTORY|FOLDER|DIRS?|OUTDIR|OUTPUT_DIR|PATH_TO_DIR)$/.test(n) || /directory/i.test(description) && /^PATH/.test(n)) return 'dir';
  if (/(^|_)(FILE|FILES|FILENAME|PATH|PATHS|INPUT|OUTPUT|CONFIG|PATTERNFILE|FILE_PATH)(_|$)/.test(n) || /^(FILE|PATH)/.test(n)) return 'path';
  if (/^(N|NUM|NUMBER|INT|INTEGER|UINT|COUNT|LINES|COLS|COLUMNS|WIDTH|HEIGHT|DEPTH|PORT|SECONDS|SECS|MS|JOBS|THREADS|LEVEL|LIMIT|MAX|MIN|FLOAT|INT32|INT64|FLOAT64)$/.test(n)) return 'number';
  return 'text';
}

function positional(token, variadic, description) {
  const optional = token.startsWith('[');
  const name = token.replace(/^[<[]|[>\]]$/g, '').replace(/\.\.\.$/, '').replace(/^<|>$/g, '');
  return { name, optional, variadic, description, type: null };
}

function positionalsFromUsage(usage, command) {
  let u = usage.replace(new RegExp('^\\S*' + escapeRe(command) + '\\s*'), '').replace(/^\S+\s+/, (w) => (w.trim().startsWith('[') || w.trim().startsWith('<') || /^[A-Z]/.test(w.trim()) ? w : ''));
  const out = [];
  for (const m of u.matchAll(/(\[)?<?([A-Z][A-Z0-9_-]*|[a-z]+(?=>))>?(\.\.\.| \.\.\.)?\]?(\.\.\.)?/g)) {
    const name = m[2];
    if (/^(OPTIONS?|FLAGS?|ARGS|COMMAND|SUBCOMMAND)$/i.test(name)) continue;
    const before = u.slice(0, m.index);
    if (/-{1,2}[\w-]+[ =]$/.test(before)) continue;           // a value of an option, not a positional
    out.push({ name, optional: Boolean(m[1]), variadic: Boolean(m[3] || m[4]), description: '', type: null });
  }
  return out.filter((p, i, a) => a.findIndex((x) => x.name === p.name) === i).slice(0, 6);
}

function isCommandSection(s) { return /\b(commands?|subcommands?)\b/.test(s); }
function isArgSection(s) { return /\b(arguments?|args|positional)\b/.test(s) && !/option/.test(s); }

function dedupe(out) {
  const seen = new Set();
  out.options = out.options.filter((o) => {
    const k = o.long || o.short;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const cs = new Set();
  out.commands = out.commands.filter((c) => (cs.has(c.name) ? false : cs.add(c.name)));
}

export function isMetaOption(o) {
  return ['--help', '--version', '-h', '-V', '--help-all'].includes(o.long || o.short) || (o.short === '-h' && !o.long);
}

// Form values → argv. values: { [optionKey]: true | string }, positionals: [string|string[]]
export function buildArgv(schema, { options = {}, positionals = [] } = {}) {
  const argv = [];
  for (const o of schema.options) {
    const key = o.long || o.short;
    const v = options[key];
    if (v == null || v === false || v === '') continue;
    if (!o.takesValue) { argv.push(key); continue; }
    if (v === true && o.optionalValue) { argv.push(key); continue; }
    if (o.long) argv.push(`${o.long}=${v}`);
    else argv.push(o.short, String(v));
  }
  schema.positionals.forEach((p, i) => {
    const v = positionals[i];
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return;
    if (Array.isArray(v)) argv.push(...v);
    else argv.push(String(v));
  });
  return argv;
}

export function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/.\x08/g, '');
}

function titleCase(s) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
