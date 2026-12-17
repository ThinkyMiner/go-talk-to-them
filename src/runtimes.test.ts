// Rule 4 pins: each summon adapter keeps the flags that confine its worker. If one of these fails, a change
// removed a confinement flag; put it back, or re-run that runtime's spike (docs/05, section 8) before changing it.
import { expect, test } from 'bun:test';
import { RUNTIMES, AGENT_CONFIG, GEMINI_SETTINGS, AGY_SETTINGS, AGY_AGENT, assistants } from './runtimes';
import { isEnvFile, cleanCheckout } from './worker';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ctx = { dir: '/tmp/wt', system: 'SYSTEM', question: 'QUESTION', out: '/tmp/wt.out' };
const argv = (id: string) => RUNTIMES[id]!.summon!.cmd(ctx);

// Runtime -> runs of argv tokens that must appear, in order, next to each other.
const PINS: Record<string, string[][]> = {
  'claude-code': [['--restricted'], ['--tools', 'Read,Grep,Glob'], ['--strict-mcp-config'], ['--permission-mode', 'dontAsk']],
  codex: [['--ephemeral'], ['--ignore-user-config'], ['--ignore-rules'], ['--strict-config'], ['-c', 'default_permissions="gttt"'],
    ['-c', 'permissions.gttt.filesystem={":minimal"="read", ":slash_tmp"="deny", ":tmpdir"="deny", ":workspace_roots"={"."="read"}}'],
    ['-c', 'permissions.gttt.network.enabled=false'], ['-c', 'approval_policy="never"'], ['-c', 'web_search="disabled"'],
    ['--disable', 'hooks'], ['--disable', 'plugins'], ['--disable', 'apps'], ['-o', ctx.out, '-']],
  gemini: [['--allowed-mcp-server-names', '__gttt_none__'], ['-e', 'none'], ['--approval-mode', 'default']],
  opencode: [['run', '--pure'], ['--agent', 'gttt']],
  antigravity: [['--agent', 'gttt'], ['--disable-slash-commands'], ['--input-format', 'stream-json']],
};

// Flags that undo a worker's confinement. None may ever appear.
const NEVER = ['--dangerously-skip-permissions', '--dangerously-bypass-approvals-and-sandbox', '--yolo', '-y', '--full-auto',
  '--sandbox', '-s', '--trust', '--force', '--approve-mcps', '--approval-mode=yolo', '--include-directories', '--add-dir'];

const has = (a: string[], run: string[]) => a.some((_, i) => run.every((t, j) => a[i + j] === t));

for (const [id, runs] of Object.entries(PINS)) {
  test(`${id} worker keeps its confinement flags`, () => {
    const c = argv(id);
    for (const run of runs) expect(has(c.argv, run), `${id} lost ${run.join(' ')}`).toBe(true);
    for (const bad of NEVER) expect(c.argv.includes(bad), `${id} has ${bad}`).toBe(false);
  });
}

test('every summon adapter is pinned', () => {
  const adapters = Object.keys(RUNTIMES).filter((k) => RUNTIMES[k]!.summon);
  expect(adapters.sort()).toEqual(Object.keys(PINS).sort());
});

test('the question never lands in argv as a flag', () => {
  for (const id of Object.keys(PINS)) {
    const c = RUNTIMES[id]!.summon!.cmd({ ...ctx, question: '--dangerously-skip-permissions' });
    const i = c.argv.indexOf('--dangerously-skip-permissions');
    // It may only appear as the value of a prompt flag or after `--`, never as a bare flag of its own.
    if (i >= 0) expect(c.argv[i - 1] === '--' || /prompt|^-p$|^-q$|--message/.test(c.argv[i - 1] ?? '')).toBe(true);
  }
});

test('gemini worker: four read tools, no glob, nothing that runs commands, checkout untrusted, no browser', () => {
  expect(GEMINI_SETTINGS.tools.core.sort()).toEqual(['list_directory', 'read_file', 'read_many_files', 'search_file_content']);
  expect(GEMINI_SETTINGS.tools.exclude).toContain('glob');
  expect([GEMINI_SETTINGS.tools.discoveryCommand, GEMINI_SETTINGS.tools.callCommand, GEMINI_SETTINGS.mcp.serverCommand]).toEqual(['', '', '']);
  expect(GEMINI_SETTINGS.security.folderTrust.enabled).toBe(true);
  expect(GEMINI_SETTINGS.ide.enabled).toBe(false);
  const env = argv('gemini').env!;
  expect(env.GEMINI_CLI_TRUSTED_FOLDERS_PATH).toBe(`${ctx.dir}.trust.json`);
  expect(env.NO_BROWSER).toBe('true');
  expect(argv('gemini').stdin!.startsWith('SYSTEM')).toBe(true);
});

test('opencode worker: everything denied but reads, no user or project config, nothing inherited', () => {
  const c = argv('opencode');
  const env = c.env!;
  const conf = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
  for (const p of [conf.permission, conf.agent.gttt.permission]) {
    expect(p['*']).toBe('deny');
    expect(Object.keys(p).sort()).toEqual(['*', 'external_directory', 'glob', 'grep', 'list', 'read']);
    expect(p.external_directory['*']).toBe('deny');
  }
  expect(conf.mcp).toEqual({});
  expect(conf.plugin).toEqual([]);
  expect(env.PWD).toBe(ctx.dir);
  expect(env.HOME).not.toBe(process.env.HOME);
  expect(env.XDG_CONFIG_HOME!.startsWith('/tmp/opencode')).toBe(true);
  for (const k of ['OPENCODE_DISABLE_PROJECT_CONFIG', 'OPENCODE_PURE', 'OPENCODE_DISABLE_CLAUDE_CODE']) expect(env[k]).toBe('1');
  for (const k of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_PERMISSION']) expect(env[k]).toBe('');
  expect(RUNTIMES.opencode!.summon!.cmd({ ...ctx, system: 'a {file:~/.ssh/id_rsa} b' }).env!.OPENCODE_CONFIG_CONTENT).not.toContain('{file:');
  expect(c.stdin).toBe('QUESTION');
});

test('the worker strips every CLI\'s project config and tracked env files', () => {
  for (const f of ['.mcp.json', '.claude', '.codex', '.gemini', '.cursor', '.grok', '.agents', '.opencode', 'opencode.json']) expect(AGENT_CONFIG).toContain(f);
  for (const f of ['.env', 'api/.env', '.env.local', '.env.production', '.envrc']) expect(isEnvFile(f), f).toBe(true);
  for (const f of ['.env.example', 'api/.env.sample', '.env.template', 'env.ts', 'src/.environment', 'x.env.md']) expect(isEnvFile(f), f).toBe(false);
});

test('cleanCheckout drops agent config, env files and symlinks that lead outside, and keeps the rest', async () => {
  const d = mkdtempSync(join(tmpdir(), 'gttt-clean-'));
  try {
    const outside = join(d, 'secret.txt'), repo = join(d, 'repo');
    writeFileSync(outside, 'secret');
    mkdirSync(join(repo, 'sub'), { recursive: true });
    mkdirSync(join(repo, '.codex'));
    for (const f of ['README.md', '.env', 'sub/.env.local', '.env.example', '.codex/config.toml']) writeFileSync(join(repo, f), 'x');
    symlinkSync(outside, join(repo, 'out-abs'));
    symlinkSync('../secret.txt', join(repo, 'sub-out'));
    symlinkSync('README.md', join(repo, 'in'));
    symlinkSync('/nonexistent/file', join(repo, 'dangling'));
    const git = (...a: string[]) => Bun.spawnSync(['git', '-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a]);
    git('init', '-q'); git('add', '-A', '-f'); git('commit', '-q', '-m', 'x');
    await cleanCheckout(repo);
    const there = (f: string) => { try { lstatSync(join(repo, f)); return true; } catch { return false; } };
    for (const f of ['.env', 'sub/.env.local', '.codex', 'out-abs', 'sub-out', 'dangling']) expect(there(f), f).toBe(false);
    for (const f of ['README.md', '.env.example', 'in']) expect(there(f), f).toBe(true);
    expect(existsSync(outside)).toBe(true); // removing the link never touches its target
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('every web app a card links to is a plain https URL', () => {
  for (const [id, r] of Object.entries(RUNTIMES)) if (r.web) expect(r.web.url, id).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9/-]*)?$/);
});

test('every local assistant can be asked: a read-only worker, or a mailbox with a reason the person reads', () => {
  for (const [id, r] of Object.entries(RUNTIMES)) {
    if (r.where !== 'local') continue;
    expect(!!r.summon !== !!r.standing, id).toBe(true); // exactly one way to answer
    if (!r.summon) expect(r.why, id).toBeTruthy();
    if (r.standing && id !== 'hermes') expect(r.standing.readsUntrusted, id).toBe(true); // web or unknown tools: through the reader
  }
  expect(assistants().map((a) => a.id).sort()).toEqual(Object.keys(RUNTIMES).sort());
});

test('antigravity worker: only read_file, default mode, deny rules, a hub-owned HOME', () => {
  expect(AGY_AGENT).toContain('tools:\n  - read_file\nmainAgent');
  expect(AGY_SETTINGS.agentMode).toBe(''); // auto mode reads outside the workspace
  expect(AGY_SETTINGS.allowNonWorkspaceAccess).toBe(false);
  expect([...AGY_SETTINGS.permissions.deny].sort()).toEqual(['command(*)', 'execute_url(*)', 'mcp(*)', 'read_url(*)', 'unsandboxed(*)', 'write_file(*)']);
  expect(argv('antigravity').env?.HOME).toBe(`${ctx.dir}.agy`);
  expect(AGENT_CONFIG).toEqual(expect.arrayContaining(['.agents', '.agent']));
});

test('antigravity cleanup removes its home and never follows the keychain link out of it', () => {
  const d = mkdtempSync(join(tmpdir(), 'gttt-agy-')), target = join(d, 'keychains'), dir = join(d, 'wt');
  mkdirSync(target); writeFileSync(join(target, 'login.keychain-db'), 'x');
  mkdirSync(join(`${dir}.agy`, 'Library'), { recursive: true });
  symlinkSync(target, join(`${dir}.agy`, 'Library', 'Keychains'));
  RUNTIMES.antigravity!.summon!.after!({ ...ctx, dir });
  expect(existsSync(`${dir}.agy`)).toBe(false);
  expect(existsSync(join(target, 'login.keychain-db'))).toBe(true);
  rmSync(d, { recursive: true, force: true });
});

test('Antigravity connects with its own command, flags before the name', () => {
  expect(RUNTIMES.antigravity!.connect!(['/bun', '/cli.ts', 'mcp', '--as', 'antigravity'])).toEqual(['agy', 'mcp', 'add', 'gttt', '--', '/bun', '/cli.ts', 'mcp', '--as', 'antigravity']);
});
