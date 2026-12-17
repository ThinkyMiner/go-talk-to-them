#!/usr/bin/env bun
// gttt: one command for the hub, the shim and setup.

import { join, resolve, dirname } from 'node:path';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, openSync, closeSync, statSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { HOME, createHub } from './hub';
import { serve } from './server';
import { RUNTIMES, assistants, type Runtime } from './runtimes';

const SOCK = join(HOME, 'hub.sock');
const UI_PORT = Number(process.env.GTTT_UI_PORT || 7337);
const GATE_PORT = Number(process.env.GTTT_GATE_PORT || 7338);
const [cmd = 'help', ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
const positional = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--'));

async function ctl(path: string, body?: unknown) {
  const res = await fetch(`http://gttt${path}`, {
    unix: SOCK, method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  } as RequestInit);
  const j = await res.json() as any;
  if (!res.ok) throw new Error(j.error ?? res.statusText);
  return j;
}

const running = () => ctl('/ctl/ping').then(() => true, () => false);

// Starts the hub in the background unless one answers, so no one has to keep a terminal open. It starts the way a
// new terminal would: a login shell with an empty environment, so a session's own variables (Claude Code's
// messaging token, say) never reach the hub or its workers, while your shell's PATH and keys do. A lock file keeps
// several sessions starting at once from racing for the socket.
async function ensureHub() {
  if (await running()) return true;
  mkdirSync(HOME, { recursive: true });
  const lock = join(HOME, 'start.lock');
  let mine = false;
  try {
    if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { force: true }); // a crashed start
    closeSync(openSync(lock, 'wx'));
    mine = true;
  } catch { /* another session is starting it */ }
  if (mine) {
    const keep = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|GTTT_\w+)$/.test(k))) as Record<string, string>;
    const log = openSync(join(HOME, 'hub.log'), 'a');
    const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
    // ponytail: an interactive login shell, so a .zshrc that execs tmux would swallow the start; then run `gttt start` yourself
    spawn(process.env.SHELL || '/bin/zsh', ['-lic', `exec ${q(process.execPath)} ${q(import.meta.path)} start`],
      { detached: true, stdio: ['ignore', log, log], env: keep, cwd: homedir() }).unref();
    closeSync(log);
  }
  for (let i = 0; i < 60 && !(await running()); i++) await Bun.sleep(250);
  if (mine) rmSync(lock, { force: true });
  return running();
}

function die(msg: string): never { console.error(msg); process.exit(1); }

async function start() {
  if (await running()) die('A gttt hub is already running.');
  const withGate = rest.includes('--gate');
  const hub = createHub();
  const server = serve(hub, { uiPort: UI_PORT, gatePort: withGate ? GATE_PORT : undefined, uiDir: resolve(import.meta.dir, '../ui') });
  console.log(`gttt hub running · home ${HOME}`);
  console.log(`Mission Control: run \`gttt open\` (http://127.0.0.1:${UI_PORT})`);
  let tunnel: ReturnType<typeof Bun.spawn> | null = null;
  let stopping = false;
  // A quick tunnel can drop (network change, sleep, a Cloudflare hiccup). Open a new one, up to three times in a
  // row; its address is new, so outside assistants need new URLs, and the hub says so.
  // cloudflared can also stay running with no connection to Cloudflare (seen after two days asleep): its /ready says
  // so, and after five minutes of that the hub replaces it.
  const openTunnel = (failures: number) => {
    const t = (tunnel = Bun.spawn(['cloudflared', 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${GATE_PORT}`], { stdout: 'ignore', stderr: 'pipe' }));
    (async () => {
      const dec = new TextDecoder();
      let seen = '', url = '', down = 0, watch: ReturnType<typeof setInterval> | undefined;
      for await (const chunk of t.stderr as ReadableStream<Uint8Array>) {
        seen += dec.decode(chunk);
        const metrics = !watch && /metrics server on (127\.0\.0\.1:\d+)/i.exec(seen)?.[1];
        if (metrics) watch = setInterval(async () => {
          const ok = await fetch(`http://${metrics}/ready`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
          down = ok ? 0 : down + 1;
          if (down === 5) { console.log('The tunnel has had no connection to Cloudflare for 5 minutes; replacing it.'); t.kill(9); }
        }, 60_000);
        const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(seen);
        if (m && !url) {
          url = m[0];
          hub.setGate(true, url);
          console.log(`Gate is public at ${url} (this address changes every time the hub starts).`);
          console.log(failures ? 'This is a new address: run gttt gate <name> again for each outside assistant, and paste its new URL.' : 'Give an outside assistant its own URL with: gttt gate chatgpt');
        }
        if (seen.length > 20000) seen = seen.slice(-2000);
      }
      clearInterval(watch);
      hub.setGate(true, null);
      if (stopping) return;
      const why = seen.split('\n').filter((l) => /\bERR\b|error|fail/i.test(l)).at(-1)?.trim().slice(0, 300);
      const n = url ? 1 : failures + 1;
      if (n <= 3) {
        const wait = 10 * 3 ** (n - 1); // 10, 30, 90 s: Cloudflare limits how often quick tunnels are made
        console.log(`The tunnel stopped${why ? ` (cloudflared said: ${why})` : ''}; opening a new one in ${wait} seconds.`);
        setTimeout(() => { if (!stopping) openTunnel(n); }, wait * 1000);
      } else {
        console.log(`The tunnel stopped; outside assistants cannot reach the gate.${why ? ` cloudflared said: ${why}` : ''} Restart the hub to try again.`);
      }
    })();
  };
  if (withGate) {
    hub.setGate(true, null);
    console.log(`Gate listening on 127.0.0.1:${GATE_PORT}; starting a Cloudflare quick tunnel…`);
    openTunnel(0);
  }
  const stop = () => { stopping = true; tunnel?.kill(); server.stop(); hub.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// The stdio shim: newline-delimited JSON-RPC from the CLI, forwarded to the hub over its socket.
async function shim() {
  const as = flag('--as');
  if (!as) die('Usage: gttt mcp --as <cli>. gttt connect writes this for you.');
  let waking: Promise<boolean> | null = null; // one start attempt at a time; a failed one is retried after a minute
  const wake = () => (waking ??= ensureHub().then((ok) => { if (!ok) setTimeout(() => { waking = null; }, 60_000).unref(); else waking = null; return ok; }));
  const rl = createInterface({ input: process.stdin });
  const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let id: unknown = null;
    try { id = JSON.parse(line).id ?? null; } catch { /* the hub will say it is malformed */ }
    const send = () => fetch('http://gttt/mcp', {
      unix: SOCK, method: 'POST', body: line,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-gttt-as': as, 'x-gttt-cwd': process.cwd() },
    } as RequestInit);
    try {
      const res = await send().catch(async (e) => { if (await wake()) return send(); throw e; });
      const body = (await res.text()).trim();
      if (body) out(JSON.parse(body));
    } catch {
      if (id !== null) out({ jsonrpc: '2.0', id, error: { code: -32000, message: `The gttt hub is not running and did not start; see ${join(HOME, 'hub.log')}` } });
    }
  });
}

// Adds { command, args } as <key>.gttt in a JSON config, keeping everything else; the old file is kept as .bak.
function connectJson(file: string, key: string, entry: { command: string; args: string[] }) {
  const snippet = `"gttt": ${JSON.stringify(entry)}`;
  let conf: any = {};
  const had = existsSync(file);
  if (had) {
    const text = readFileSync(file, 'utf8');
    try { conf = text.trim() ? JSON.parse(text) : {}; } catch {
      throw new Error(`${file} is not plain JSON (comments?), so gttt left it alone. Add this inside "${key}" yourself:\n  ${snippet}`);
    }
    const obj = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
    if (!obj(conf) || (conf[key] !== undefined && !obj(conf[key]))) throw new Error(`${file} is not the shape gttt expects. Add inside "${key}":\n  ${snippet}`);
    copyFileSync(file, file + '.bak');
  } else {
    mkdirSync(dirname(file), { recursive: true });
  }
  conf[key] = { ...(conf[key] ?? {}), gttt: entry };
  writeFileSync(file, JSON.stringify(conf, null, 2) + '\n');
  return `added to ${file}${had ? ` (the previous version is ${file}.bak)` : ''}`;
}

// Absolute bun and script: apps that start MCP servers without your shell PATH (Claude Desktop) still find both.
const shimFor = (id: string) => [process.execPath, import.meta.path, 'mcp', '--as', id];
const shellLine = (argv: string[]) => argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');

// Adds gttt to one CLI with that CLI's own command, or its JSON config. Returns what happened; throws if it could
// not. quiet (for setup): the CLI's output is kept, not shown, and it gets no keyboard.
function connectOne(id: string, quiet: boolean): string {
  const r = RUNTIMES[id];
  if (!r || r.where !== 'local') {
    const local = Object.keys(RUNTIMES).filter((k) => RUNTIMES[k]!.where === 'local');
    throw new Error(`Unknown CLI "${id}". Known: ${local.join(', ')}. Outside assistants use: gttt gate ${id}`);
  }
  const shim = shimFor(id);
  if (r.json) return connectJson(r.json.file.replace(/^~/, homedir()), r.json.key, { command: shim[0]!, args: shim.slice(1) });
  if (!r.connect) throw new Error(`${r.label} has no command for adding MCP servers. ${r.connectHow?.(shim) ?? ''}`);
  if (r.bin && !Bun.which(r.bin)) throw new Error(`${r.label} (${r.bin}) is not on your PATH.`);
  if (!quiet) console.log(`Running: ${shellLine(r.connect(shim))}`);
  const io = quiet ? 'pipe' : 'inherit';
  const p = Bun.spawnSync(r.connect(shim), {
    stdin: r.connectStdin !== undefined ? Buffer.from(r.connectStdin) : quiet ? 'ignore' : 'inherit', stdout: io, stderr: io,
  });
  const said = quiet ? `${p.stdout ?? ''}${p.stderr ?? ''}`.trim() : '';
  if (p.exitCode && /already (exists|configured|added|present)/i.test(said)) return 'already connected';
  if (p.exitCode) throw new Error(`${r.label} said no (exit ${p.exitCode})${said ? `: ${said.split('\n').pop()}` : ''}. If gttt is already there, that is fine.`);
  return 'connected';
}

function connect(want?: string) {
  if (!want) {
    console.log('Assistants on this machine (gttt connect <name> adds gttt to one; gttt setup does them all). Each can ask the others; how it answers:\n');
    for (const a of assistants().filter((x) => x.where === 'local')) {
      const role = a.worker ? 'from a fresh read-only copy of a folder' : 'from its own mailbox, when you next use it';
      console.log(`  ${a.id.padEnd(15)} ${(a.installed ? 'installed' : 'not found').padEnd(10)} ${role}`);
    }
    console.log('\nOutside assistants (ChatGPT, Claude.ai, Grok on the web) join through the gate: gttt gate <name>');
    return;
  }
  try {
    const did = connectOne(want, false);
    console.log(`${RUNTIMES[want]!.label}: ${did}. Start a new session; it can ask the others through gttt.`);
  } catch (e) { die((e as Error).message); }
}

async function openMissionControl() {
  if (!(await ensureHub())) die(`The hub did not start; see ${join(HOME, 'hub.log')}`);
  const { url } = await ctl('/ctl/open');
  Bun.spawn([process.platform === 'darwin' ? 'open' : 'xdg-open', url], { stdout: 'ignore', stderr: 'ignore' });
  console.log(`Opening Mission Control. If no browser opened, visit this one-time link within 2 minutes:\n${url}`);
}

// One step for everything on this Mac: find the assistants, connect gttt to each (one yes), start the hub, open
// Mission Control. Names limit it to those; nothing is picked for you.
async function setup() {
  const picked = rest.filter((a) => !a.startsWith("--"));
  const bad = picked.filter((id) => RUNTIMES[id]?.where !== 'local');
  if (bad.length) die(`Unknown CLI: ${bad.join(', ')}. gttt connect lists the ones gttt knows.`);
  const found = assistants().filter((a) => a.where === 'local' && a.installed && (!picked.length || picked.includes(a.id)));
  if (!found.length) die(picked.length ? 'None of those is installed.' : 'No assistant CLIs found on this Mac. gttt connect lists the ones gttt knows.');
  console.log('Found on this Mac:');
  for (const a of found) console.log(`  ${a.label.padEnd(15)} answers ${a.worker ? 'from a fresh read-only copy of a folder' : 'from its own mailbox, when you next use it'}${a.needs ? `; ${a.needs}` : ''}`);
  if (!rest.includes('--yes')) {
    if (!process.stdin.isTTY) return console.log('\nTo connect them all: gttt setup --yes. To pick some: gttt setup codex antigravity');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ans = await new Promise<string>((r) => rl.question(`\nConnect gttt to ${picked.length ? 'these' : 'all of them'}, so each can ask the others? [Y/n] `, r));
    rl.close();
    if (/^n/i.test(ans.trim())) return console.log('Nothing changed. To pick some: gttt setup codex antigravity');
  }
  console.log('');
  for (const a of found) {
    try { console.log(`  ${a.label.padEnd(15)} ${connectOne(a.id, true)}`); }
    catch (e) { console.log(`  ${a.label.padEnd(15)} not connected. ${(e as Error).message} By hand: gttt connect ${a.id}`); }
  }
  if (!(await ensureHub())) die(`\nThe hub did not start; see ${join(HOME, 'hub.log')}`);
  console.log('\nThe hub is running, and starts by itself whenever an assistant needs it.');
  console.log('');
  await doctor(); // a login or model problem shows up now, not in the middle of someone's question
  if (!rest.includes('--no-open')) await openMissionControl();
  const n = found.map((a) => a.label);
  console.log(`\nStart a new session in any of them (open ones need a restart to see gttt) and say, for example:
  "Ask ${n[n.length - 1]} what it thinks of this change."${n.length > 1 ? `\n  "Get ${n[0]} and ${n[1]} to review this file, then compare their answers."` : ''}
  "Ask me in Mission Control before you delete anything."`);
}

// Each assistant with a worker answers one word through its real confined command; mailboxes can only be listed.
async function doctor() {
  if (!(await ensureHub())) die(`The hub did not start; see ${join(HOME, 'hub.log')}`);
  console.log('Checking that each assistant can answer: one word each, through its read-only worker (up to two minutes)…');
  const r = await ctl('/ctl/doctor') as { workers: { id: string; label: string; ok: boolean; ms?: number; why?: string }[]; mailboxes: { label: string }[] };
  for (const w of r.workers) console.log(w.ok ? `  ok    ${w.label.padEnd(15)} answered in ${((w.ms ?? 0) / 1000).toFixed(1)} s` : `  needs ${w.label.padEnd(15)} ${w.why}`);
  const bad = r.workers.filter((w) => !w.ok);
  if (bad.length) {
    console.log(`\nUntil fixed, anyone who asks ${bad.map((w) => w.label).join(', ')} is told why at once, and gttt starts nothing.` +
      `\nTo fix: open ${bad.length > 1 ? 'each' : 'it'} in a terminal (${bad.map((w) => RUNTIMES[w.id]?.bin ?? w.id).join(', ')}), sign in or pick a model that works, then run gttt doctor again.`);
  }
  if (r.mailboxes.length) console.log(`\n${r.mailboxes.map((m) => m.label).join(', ')} answer${r.mailboxes.length > 1 ? '' : 's'} from ${r.mailboxes.length > 1 ? 'their' : 'its'} own sessions: open ${r.mailboxes.length > 1 ? 'each' : 'it'} once to check it is signed in and its model works.`);
}

async function main() {
  switch (cmd) {
    case 'start': return start();
    case 'mcp': return shim();
    case 'open': return openMissionControl();
    case 'setup': return setup();
    case 'doctor': return doctor();
    case 'add': {
      // No --runtime: every installed assistant that answers from a read-only copy, so none is the default.
      const one = flag('--runtime');
      const all = assistants().filter((a) => a.worker && a.installed);
      if (!one && !all.length) die('No assistant that can answer from a read-only copy is installed. See: gttt connect');
      if (!one && flag('--name')) die('--name needs --runtime: it names one assistant.');
      for (const runtime of one ? [one] : all.map((a) => a.id)) {
        const r = await ctl('/ctl/add', { path: resolve(positional[0] ?? '.'), circle: flag('--circle'), name: flag('--name'), runtime });
        console.log(`${r.name} is ${r.id}${r.path ? ` (${r.path})` : ', a mailbox its own sessions check'}, circle ${r.circle}.`);
      }
      return;
    }
    case 'connect': return connect(positional[0]);
    case 'gate': {
      const holder = positional[0] ?? 'chatgpt';
      const r = await ctl('/ctl/gate', { holder });
      if (!r.url) die(`Saved, but the gate has no public address yet. Start the hub with \`gttt start --gate\`, then run \`gttt gate ${holder}\` again.`);
      console.log(`Connector URL for ${holder} (secret: anyone with it can knock on your gate; asks still need your pass):\n${r.url}`);
      console.log('Running this again makes a new URL and retires the old one.');
      return;
    }
    case 'status': {
      const s = await ctl('/ctl/status');
      console.log(`hub: running · Mission Control ${s.ui} · gate ${s.gate ? `on, ${s.tunnel ?? 'no tunnel yet'}` : 'off'}`);
      for (const r of s.state.residents) console.log(`  ${r.name.padEnd(10)} ${r.label.padEnd(36)} ${r.status_text}${r.mail_waiting ? ` · ${r.mail_waiting} letter(s) waiting` : ''}`);
      if (s.state.waiting.length) console.log(`${s.state.waiting.length} pass request(s) waiting for you in Mission Control.`);
      return;
    }
    case 'watch': {
      const res = await fetch('http://gttt/ctl/watch', { unix: SOCK } as RequestInit);
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body as ReadableStream<Uint8Array>) {
        buf += dec.decode(chunk);
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!data) continue;
          const { at, type, id: _id, ...rest } = JSON.parse(data);
          console.log(`${new Date(at).toLocaleTimeString()}  ${type.padEnd(18)} ${Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ')}`);
        }
      }
      return;
    }
    default:
      console.log(`gttt: a post office for your AI assistants

  gttt setup [cli...] [--yes]   connect gttt to every assistant on this Mac (or the ones named), start the hub, open Mission Control
  gttt start [--gate]           run the hub; --gate also opens the door for outside assistants through a tunnel
  gttt open                     open Mission Control in your browser
  gttt connect [cli]            add gttt to a CLI's MCP config (claude-code, codex, gemini, ...); no name lists them
  gttt add [path] [--runtime <cli>] [--circle local|outside] [--name Pip]
                                register a git repository so assistants can ask it questions; every installed
                                CLI that answers from a read-only copy joins, or only --runtime's
  gttt gate <name>              make the connector URL for an outside assistant (chatgpt, claude-ai, grok)
  gttt status | watch           what the hub is doing
  gttt doctor                   check that each assistant can answer, and say what to fix
  gttt mcp --as <cli>           the MCP server for a CLI session (gttt connect puts this in its config)`);
  }
}

main().catch((err) => die(err?.code === 'ConnectionRefused' || err?.code === 'ENOENT' || /Unable to connect|ENOENT|ECONNREFUSED|FailedToOpenSocket/.test(String(err))
  ? 'The gttt hub is not running. Start it with: gttt start'
  : String(err?.message ?? err)));
