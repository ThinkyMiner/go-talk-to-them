#!/usr/bin/env bun
// gttt: one command for the hub, the shim and setup.

import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { HOME, createHub } from './hub';
import { serve } from './server';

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
      return console.log(`${r.name} is ${r.id} (${r.path}), circle ${r.circle}.`);
    }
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
  gttt add [path] [--circle local|outside] [--name Pip]
                                register a git repository so assistants can ask it questions
  gttt gate <name>              make the connector URL for an outside assistant (chatgpt)
  gttt status | watch           what the hub is doing
  gttt mcp --as claude-code     the MCP server for a CLI session (put this in its MCP config)`);
  }
}

main().catch((err) => die(err?.code === 'ConnectionRefused' || err?.code === 'ENOENT' || /Unable to connect|ENOENT|ECONNREFUSED|FailedToOpenSocket/.test(String(err))
  ? 'The gttt hub is not running. Start it with: gttt start'
  : String(err?.message ?? err)));
