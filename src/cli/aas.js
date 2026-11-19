#!/usr/bin/env node
// Command-line front end to the same engine the desktop app uses.
import { Engine } from '../engine/index.js';

const HELP = `aas: Awesome App Store from the command line

  aas search <words>             search GitHub
  aas plan <owner/repo>          show the ways to install it, best first
  aas install <owner/repo> [N]   install with way N (default: the best)
  aas list                       installed apps
  aas run <owner/repo> [args…]   start it (CLI apps get the args)
  aas form <owner/repo> [sub…]   show the CLI Studio form parsed from --help
  aas remove <owner/repo>        uninstall
  aas awesome <owner/repo>       read an awesome list
  aas status                     platform, tools, rate limit

Data lives in AAS_HOME (default ~/.local/share/awesome-app-store).`;

const [cmd, ...rest] = process.argv.slice(2);
const engine = new Engine();
const json = process.env.AAS_JSON === '1';

function out(obj) {
  console.log(json ? JSON.stringify(obj, null, 2) : obj);
}

async function main() {
  switch (cmd) {
    case 'status': return out(engine.status());
    case 'search': {
      const r = await engine.search(rest.join(' '));
      if (r.direct) return out(`Repo: ${r.direct.owner}/${r.direct.repo}`);
      for (const i of r.items) console.log(`${String(i.stars).padStart(7)}★  ${i.owner}/${i.repo}  ${i.description.slice(0, 80)}`);
      return;
    }
    case 'plan': {
      const d = await engine.details(rest[0]);
      if (json) return out(d.candidates);
      console.log(`${d.info.fullName}: ${d.info.description}\n${d.trust.label}: ${d.trust.signals.map((s) => s.text).join('; ')}\n`);
      if (!d.candidates.length) console.log('No way to install this repo was found.');
      for (const c of d.candidates) {
        console.log(`[${c.index}] ${c.available ? '' : '(unavailable) '}${c.title}  — ${c.detail}  (confidence ${c.confidence}, ${c.kind})`);
        if (c.reason) console.log(`    ${c.reason}`);
        for (const p of c.plan) console.log(`    • ${p}`);
        console.log(`    → ${c.then}`);
      }
      return;
    }
    case 'install': {
      let lastStep = -1;
      engine.on('event', (e) => {
        if (e.channel !== 'job') return;
        if (e.type === 'step' && e.index !== lastStep) { lastStep = e.index; console.log(`[${e.index + 1}/${e.total + 1}] ${e.text}`); }
        else if (e.type === 'log' && process.env.AAS_VERBOSE) console.log('    ' + e.line);
      });
      const app = await engine.install(rest[0], Number(rest[1] || 0));
      console.log(`\nInstalled ${app.name} ${app.version} (${app.kind}, ${(app.sizeBytes / 1e6).toFixed(1)} MB)`);
      console.log(`Check: ${app.verified.ok ? 'passed' : 'FAILED'}: ${app.verified.check} → ${app.verified.output}`);
      console.log(`Launch: ${JSON.stringify(app.launch)}`);
      return;
    }
    case 'list':
      for (const a of engine.installedApps()) console.log(`${a.id}  ${a.version}  ${a.kind}  ${a.strategy}  ${a.verified?.ok ? 'verified' : 'unverified'}`);
      return;
    case 'form': {
      const [id, ...sub] = rest;
      const f = await engine.cliHelp(id, sub);
      return out(json ? f.schema : summarizeSchema(f.schema));
    }
    case 'run': {
      const [id, ...args] = rest;
      const app = engine.library.get(id);
      if (!app) throw new Error('Not installed');
      engine.on('event', (e) => {
        if (e.channel !== 'run') return;
        if (e.type === 'out') process.stdout.write(e.text);
        if (e.type === 'ready' && e.url) console.log(`\nReady: ${e.url}  (Ctrl-C to stop)`);
        if (e.type === 'exit') { console.log(`\n[exit ${e.code}]`); if (app.kind === 'cli') process.exit(e.code || 0); }
      });
      const r = app.launch.kind === 'cli' ? engine.cliRun(id, { raw: args }) : await engine.launch(id);
      if (r.sandboxed) console.error('[sandboxed]');
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, async () => { await engine.shutdown(); process.exit(0); });
      if (app.launch.kind === 'gui') setTimeout(() => process.exit(0), 1500);
      return;
    }
    case 'remove':
      return out((await engine.uninstall(rest[0])) ? 'Removed' : 'Not installed');
    case 'awesome': {
      const l = await engine.awesomeList(rest[0]);
      console.log(`${l.owner}/${l.repo}: ${l.count} repos in ${l.sections.length} sections`);
      for (const s of l.sections.slice(0, 12)) console.log(`  ${s.title} (${s.items.length}): ${s.items.slice(0, 4).map((i) => i.owner + '/' + i.repo).join(', ')}`);
      return;
    }
    default:
      console.log(HELP);
  }
}

function summarizeSchema(s) {
  const lines = [`usage: ${s.usage}`, s.description && `about: ${s.description}`];
  for (const p of s.positionals) lines.push(`  arg ${p.name}${p.optional ? '?' : ''}${p.variadic ? '…' : ''} [${p.type}] ${p.description}`);
  for (const o of s.options) lines.push(`  ${o.flags.join(', ')}${o.valueName ? ' ' + o.valueName : ''} [${o.type}${o.choices.length ? ': ' + o.choices.join('|') : ''}${o.default ? ', default ' + o.default : ''}] ${o.description.slice(0, 70)}`);
  for (const c of s.commands) lines.push(`  cmd ${c.name}: ${c.description}`);
  return lines.filter(Boolean).join('\n');
}

main().catch((err) => {
  console.error('Error:', err.message);
  if (err.log && process.env.AAS_VERBOSE) console.error(err.log);
  process.exit(1);
});
