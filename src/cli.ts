#!/usr/bin/env bun
// gttt: one command for the hub, the shim and setup.

import { join, resolve, dirname } from 'node:path';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { HOME, createHub } from './hub';
import { serve } from './server';
import { RUNTIMES, type Runtime } from './runtimes';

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

function die(msg: string): never { console.error(msg); process.exit(1); }

async function start() {
  if (await running()) die('A gttt hub is already running.');
  const withGate = rest.includes('--gate');
  const hub = createHub();
  const server = serve(hub, { uiPort: UI_PORT, gatePort: withGate ? GATE_PORT : undefined, uiDir: resolve(import.meta.dir, '../ui') });
  console.log(`gttt hub running · home ${HOME}`);
  console.log(`Mission Control: run \`gttt open\` (http://127.0.0.1:${UI_PORT})`);
  let tunnel: ReturnType<typeof Bun.spawn> | null = null;
  if (withGate) {
    hub.setGate(true, null);
    console.log(`Gate listening on 127.0.0.1:${GATE_PORT}; starting a Cloudflare quick tunnel…`);
    tunnel = Bun.spawn(['cloudflared', 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${GATE_PORT}`], { stdout: 'ignore', stderr: 'pipe' });
    (async () => {
      const dec = new TextDecoder();
      let seen = '';
      for await (const chunk of tunnel!.stderr as ReadableStream<Uint8Array>) {
        seen += dec.decode(chunk);
        const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(seen);
        if (m && !hub.tunnelUrl()) {
          hub.setGate(true, m[0]);
          console.log(`Gate is public at ${m[0]} (this address changes every time the hub starts).`);
          console.log('Give an outside assistant its own URL with: gttt gate chatgpt');
        }
        if (seen.length > 20000) seen = seen.slice(-2000);
      }
      console.log('The tunnel stopped; outside assistants cannot reach the gate.');
      hub.setGate(true, null);
    })();
  }
  const stop = () => { tunnel?.kill(); server.stop(); hub.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// The stdio shim: newline-delimited JSON-RPC from the CLI, forwarded to the hub over its socket.
async function shim() {
  const as = flag('--as') ?? 'claude-code';
  const rl = createInterface({ input: process.stdin });
  const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let id: unknown = null;
    try { id = JSON.parse(line).id ?? null; } catch { /* the hub will say it is malformed */ }
    try {
      const res = await fetch('http://gttt/mcp', {
        unix: SOCK, method: 'POST', body: line,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-gttt-as': as, 'x-gttt-cwd': process.cwd() },
      } as RequestInit);
      const body = (await res.text()).trim();
      if (body) out(JSON.parse(body));
    } catch {
      if (id !== null) out({ jsonrpc: '2.0', id, error: { code: -32000, message: 'The gttt hub is not running. Start it with: gttt start' } });
    }
  });
}

// Adds { command, args } as <key>.gttt in a JSON config, keeping everything else; the old file is kept as .bak.
function connectJson(r: Runtime, file: string, key: string, entry: { command: string; args: string[] }) {
  const snippet = `"gttt": ${JSON.stringify(entry)}`;
  let conf: any = {};
  const had = existsSync(file);
  if (had) {
    const text = readFileSync(file, 'utf8');
    try { conf = text.trim() ? JSON.parse(text) : {}; } catch {
      die(`${file} is not plain JSON (comments?), so gttt left it alone. Add this inside "${key}" yourself:\n  ${snippet}`);
    }
    const obj = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
    if (!obj(conf) || (conf[key] !== undefined && !obj(conf[key]))) die(`${file} is not the shape gttt expects. Add inside "${key}":\n  ${snippet}`);
    copyFileSync(file, file + '.bak');
  } else {
    mkdirSync(dirname(file), { recursive: true });
  }
  conf[key] = { ...(conf[key] ?? {}), gttt: entry };
  writeFileSync(file, JSON.stringify(conf, null, 2) + '\n');
  console.log(`Added gttt to ${file}${had ? ` (the previous version is ${file}.bak)` : ''}.\nRestart ${r.label}, then ask it to call the gttt roster tool.`);
}

// Adds the shim to a CLI's MCP config with that CLI's own command, or says where it goes.
function connect(want?: string) {
  // Absolute bun and script: apps that start MCP servers without your shell PATH (Claude Desktop) still find both.
  const gttt = [process.execPath, import.meta.path];
  const local = Object.entries(RUNTIMES).filter(([, r]) => r.where === 'local');
  const how = (id: string, r: Runtime) => {
    const shim = [...gttt, 'mcp', '--as', id];
    return r.connect ? r.connect(shim).map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ') : r.connectHow?.(shim) ?? '';
  };
  if (!want) {
    console.log('Assistants on this machine (gttt connect <name> adds gttt to one):\n');
    for (const [id, r] of local) {
      const found = r.bin && (Bun.which(r.bin) || existsSync(r.bin));
      const role = r.summon ? `answers as a read-only worker (gttt add <repo> --runtime ${id})`
        : r.standing ? `gets its own mailbox (gttt add --runtime ${id})` : 'asks others from its live sessions';
      console.log(`  ${id.padEnd(15)} ${(found ? 'installed' : 'not found').padEnd(10)} ${role}`);
    }
    console.log('\nOutside assistants (ChatGPT, Claude.ai, Grok on the web) join through the gate: gttt gate <name>');
    return;
  }
  const r = RUNTIMES[want];
  if (!r || r.where !== 'local') die(`Unknown CLI "${want}". Known: ${local.map(([id]) => id).join(', ')}. Outside assistants use: gttt gate ${want}`);
  const shim = [...gttt, 'mcp', '--as', want];
  if (r.json) return connectJson(r, r.json.file.replace(/^~/, homedir()), r.json.key, { command: shim[0]!, args: shim.slice(1) });
  if (!r.connect) return console.log(`${r.label} has no command for adding MCP servers. ${how(want, r)}`);
  if (r.bin && !Bun.which(r.bin)) die(`${r.label} (${r.bin}) is not on your PATH.`);
  console.log(`Running: ${how(want, r)}`);
  const p = Bun.spawnSync(r.connect([...gttt, 'mcp', '--as', want]), {
    stdin: r.connectStdin === undefined ? 'inherit' : Buffer.from(r.connectStdin), stdout: 'inherit', stderr: 'inherit',
  });
  if (p.exitCode) die(`${r.label} said no (exit ${p.exitCode}). If gttt is already there, that is fine.`);
  console.log(`Done. Start a new ${r.label} session and ask it to call the gttt roster tool.`);
}

async function main() {
  switch (cmd) {
    case 'start': return start();
    case 'mcp': return shim();
    case 'open': {
      const { url } = await ctl('/ctl/open');
      Bun.spawn([process.platform === 'darwin' ? 'open' : 'xdg-open', url], { stdout: 'ignore', stderr: 'ignore' });
      return console.log(`Opening Mission Control. If no browser opened, visit this one-time link within 2 minutes:\n${url}`);
    }
    case 'add': {
      const r = await ctl('/ctl/add', { path: resolve(positional[0] ?? '.'), circle: flag('--circle'), name: flag('--name'), runtime: flag('--runtime') });
      return console.log(`${r.name} is ${r.id}${r.path ? ` (${r.path})` : ', a mailbox its own sessions check'}, circle ${r.circle}.`);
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

  gttt start [--gate]           run the hub; --gate also opens the door for outside assistants through a tunnel
  gttt open                     open Mission Control in your browser
  gttt connect [cli]            add gttt to a CLI's MCP config (claude-code, codex, gemini, ...); no name lists them
  gttt add [path] [--runtime claude-code] [--circle local|outside] [--name Pip]
                                register a git repository so assistants can ask it questions;
                                --runtime picks which CLI's read-only worker answers
  gttt gate <name>              make the connector URL for an outside assistant (chatgpt, claude-ai, grok)
  gttt status | watch           what the hub is doing
  gttt mcp --as <cli>           the MCP server for a CLI session (gttt connect puts this in its config)`);
  }
}

main().catch((err) => die(err?.code === 'ConnectionRefused' || err?.code === 'ENOENT' || /Unable to connect|ENOENT|ECONNREFUSED|FailedToOpenSocket/.test(String(err))
  ? 'The gttt hub is not running. Start it with: gttt start'
  : String(err?.message ?? err)));
