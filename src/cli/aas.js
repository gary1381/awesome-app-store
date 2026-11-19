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

For AI agents (the same verbs the MCP server offers):
  aas mcp                        MCP server on stdin/stdout, for Claude Code, Codex, Cursor…
  aas find <words>               apps for a task, e.g. aas find convert docx to pdf
  aas tools <app> [words]        what an app can do, with each verb's input
  aas do <app> <verb> [k=v …]    run a verb; or: aas do <app> <verb> --json '{"k":"v"}'
  aas agent                      agent settings, waiting requests, recent activity
  aas agent allow <request-id>   approve what an agent asked for (deny: aas agent deny <id>)
  aas agent enable <app> <verb>  turn on a verb in a sensitive app (disable: aas agent disable …)
  aas agent connect              how to add the store to Claude Code, Codex and others
  aas agent skill                print a SKILL.md for agents that use a terminal instead of MCP

Data lives in AAS_HOME (default ~/.local/share/awesome-app-store).`;

const [cmd, ...rest] = process.argv.slice(2);
const engine = new Engine();
const hub = engine.agent;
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
    case 'mcp': {
      const { serve } = await import('../mcp/server.js');
      return serve({ engine });
    }
    case 'find':
      return print(hub.find(rest.join(' ')));
    case 'tools':
      return print(hub.tools(rest[0], rest.slice(1).join(' ')));
    case 'do': {
      const [id, verb, ...kv] = rest;
      const input = kv[0] === '--json' ? JSON.parse(kv[1] || '{}') : Object.fromEntries(kv.map((x) => {
        const i = x.indexOf('=');
        if (i < 1) throw new Error(`Expected key=value, got "${x}"`);
        const v = x.slice(i + 1);
        return [x.slice(0, i), /^(true|false)$/.test(v) ? v === 'true' : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v];
      }));
      const r = await hub.run(id, verb, input, { client: process.env.AAS_CLIENT || 'aas do' });
      print(r);
      await engine.shutdown();
      process.exitCode = r.ok ? 0 : 2;
      return;
    }
    case 'agent':
      return agentCommand(rest);
    default:
      console.log(HELP);
  }
}

function print(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

async function agentCommand([sub, ...args]) {
  switch (sub) {
    case undefined:
    case 'status': {
      const s = hub.status();
      if (json) return print(s);
      console.log(`AI agents: ${s.enabled ? 'on' : 'off'}   workspace: ${s.workspace}   installs: ${s.install}   sandbox: ${s.sandbox ? 'yes' : 'no'}`);
      for (const a of s.sensitiveApps) console.log(`  ${a.name}: ${a.verbs.map((v) => `${v.name} ${v.on ? 'on' : 'off'}`).join(', ')}`);
      if (s.requests.length) console.log('\nWaiting for you:');
      for (const r of s.requests) console.log(`  ${r.id}  ${r.client} wants to ${r.kind} ${r.appName}   → aas agent allow ${r.id}`);
      if (s.activity.length) console.log('\nRecent:');
      for (const a of s.activity.slice(0, 15)) console.log(`  ${new Date(a.at).toLocaleString()}  ${a.client}  ${a.app} ${a.verb}  ${a.ok ? 'ok' : 'failed' + (a.error ? ': ' + a.error : '')}`);
      return;
    }
    case 'allow':
    case 'deny':
      return print(hub.answer(args[0], sub === 'allow'));
    case 'enable':
    case 'disable':
      hub.setSettings({ allow: { app: args[0], verb: args[1], on: sub === 'enable' } });
      return console.log(`${args[1]} is now ${sub === 'enable' ? 'on' : 'off'} for agents`);
    case 'set': {
      const patch = Object.fromEntries(args.map((x) => x.split('=')).map(([k, v]) => [k, v === 'true' ? true : v === 'false' ? false : v]));
      return print(hub.setSettings(patch));
    }
    case 'connect': {
      const c = hub.status().connect;
      console.log(`Claude Code:\n  ${c.claudeCode}\n\nCodex (~/.codex/config.toml):\n${c.codex.replace(/^/gm, '  ')}\n\nCursor, Claude Desktop and others (JSON):\n${c.json.replace(/^/gm, '  ')}`);
      return;
    }
    case 'skill': {
      const { skillMarkdown } = await import('../engine/agent-skill.js');
      return process.stdout.write(skillMarkdown(hub));
    }
    default:
      throw new Error(`Unknown: aas agent ${sub}. See aas help.`);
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
