// Every assistant gttt knows (doc 04, section 3): its character, how a live session joins (MCP), and,
// for local CLIs whose confinement was verified, how the hub summons a read-only worker.
// A summon adapter must meet rule 4: reads only inside the clean checkout, no writes, no shell outside an OS
// sandbox, no web tools, none of the user's or the repository's MCP servers, plugins or hooks.
// src/runtimes.test.ts pins the flags that give each adapter that confinement.

export type SummonCtx = { dir: string; system: string; question: string; out: string };
export type Summon = {
  cmd: (c: SummonCtx) => { argv: string[]; env?: Record<string, string>; stdin?: string };
  answer: (stdout: string, c: SummonCtx, stderr: string) => string | Promise<string>;
  prepare?: (c: SummonCtx) => void; // checks and files before the run; throw to refuse
  after?: (c: SummonCtx) => void; // cleanup once the worker is done, success or not
};
export type Runtime = {
  label: string; // what it is, e.g. 'Codex'
  name: string; // its character in Mission Control
  short?: string; // address prefix for its workspaces (defaults to the runtime id)
  where: 'local' | 'outside';
  bin?: string; // the local CLI's command, to find it on PATH
  web?: { url: string; label: string }; // its own web app, offered from its card in Mission Control
  why?: string; // a local CLI with no worker: why not, in words the person reads on its card
  needs?: () => string | null; // what the person must still do before its worker can answer, or null
  // An assistant with its own memory and life (doc 04 section 4): one mailbox resident, <short>@local, whatever
  // directory its sessions run in. reads_untrusted: its replies reach others only through the reader.
  standing?: { readsUntrusted: boolean };
  summon?: Summon;
  // Given the shim's argv (`gttt mcp --as <id>`): the CLI's own command that adds it at user scope,
  // or, when the CLI has none, what to put where.
  connect?: (shim: string[]) => string[];
  connectStdin?: string; // answers the connect command's prompts
  json?: { file: string; key: string }; // or a JSON config where gttt connect adds { command, args } under key.gttt
  connectHow?: (shim: string[]) => string;
};

import { existsSync, readFileSync, realpathSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

const realBin = (b: string) => { const p = Bun.which(b); return p ? realpathSync(p) : b; };

export const GEMINI_SETTINGS = {
  tools: {
    core: ['read_file', 'read_many_files', 'search_file_content', 'list_directory'],
    exclude: ['run_shell_command', 'write_file', 'replace', 'web_fetch', 'google_web_search', 'save_memory', 'write_todos', 'glob'],
    discoveryCommand: '', callCommand: '', allowed: [],
  },
  mcp: { serverCommand: '', allowed: ['__gttt_none__'] },
  security: { folderTrust: { enabled: true } },
  experimental: { extensionManagement: true, codebaseInvestigatorSettings: { enabled: false } },
  ide: { enabled: false }, // a connected IDE's trust overrides DO_NOT_TRUST
  general: { checkpointing: { enabled: false }, disableAutoUpdate: true, disableUpdateNag: true },
  privacy: { usageStatisticsEnabled: false }, telemetry: { enabled: false },
  context: { loadMemoryFromIncludeDirectories: false }, useSmartEdit: false, useWriteTodos: false,
};

// Once per hub: the version this confinement was checked on, and nothing the system scope cannot override.
let geminiChecked: true | undefined;
function geminiCheck(): true {
  const v = Bun.spawnSync(['gemini', '--version']).stdout.toString().trim();
  if (!v.startsWith('0.10.')) throw new Error(`Gemini CLI ${v || '(not found)'} is not 0.10.x, the version whose worker confinement was checked. Re-run its spike (docs/05 section 8) first.`);
  const user = join(homedir(), '.gemini', 'settings.json');
  if (existsSync(user) && /"includeDirectories"\s*:\s*\[\s*"/.test(readFileSync(user, 'utf8'))) {
    throw new Error('~/.gemini/settings.json sets context.includeDirectories, which would let the worker read outside the checkout.');
  }
  return true;
}

// Claude Code's JSON result: { result, is_error, structured_output, ... }.
export function claudeJson(stdout: string) {
  let j: any;
  try { j = JSON.parse(stdout); } catch { throw new Error(stdout.trim().slice(0, 300) || 'claude printed nothing'); }
  if (j.is_error) throw new Error(String(j.result || j.subtype || 'claude reported an error').slice(0, 300));
  return j;
}

export const CLAUDE = process.env.GTTT_CLAUDE || 'claude';

export const RUNTIMES: Record<string, Runtime> = {
  'claude-code': {
    label: 'Claude Code', name: 'Pip', short: 'claude', where: 'local', web: { url: 'https://claude.ai/code', label: 'Claude Code on the web' },
    // Spike 1: --restricted drops the code-running tools, ignores settings files and refuses reads outside the cwd.
    summon: {
      cmd: (c) => ({
        argv: [CLAUDE, '-p', '--restricted', '--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--permission-mode', 'dontAsk',
          '--no-session-persistence', '--output-format', 'json', '--append-system-prompt', c.system],
        stdin: c.question,
      }),
      answer: (out) => String(claudeJson(out).result ?? ''),
    },
    bin: 'claude',
    connect: (shim) => ['claude', 'mcp', 'add', '--scope', 'user', 'gttt', '--', ...shim],
  },
  // Codex has no read tool: it reads with shell commands inside Seatbelt. The built-in read-only sandbox reads the
  // whole disk, so the worker defines its own permission profile (Beta in 0.171): the checkout plus system paths,
  // no /tmp, no home, no writes, no network. --ignore-user-config drops the user's MCP servers, plugins and trusted
  // folders; the checkout is untrusted, so its .codex config is skipped. Spike: 2026-12-09, codex-cli 0.171.0.
  codex: {
    label: 'Codex', name: 'Marlow', where: 'local', bin: 'codex', web: { url: 'https://chatgpt.com/codex', label: 'Codex on the web' },
    summon: {
      prepare: () => {
        // Any sandbox_mode in a config layer silently brings back the whole-disk sandbox.
        for (const f of ['/etc/codex/config.toml', '/etc/codex/managed_config.toml']) {
          if (existsSync(f) && /^\s*sandbox_mode\s*=/m.test(readFileSync(f, 'utf8'))) throw new Error(`${f} sets sandbox_mode, which turns off the worker's confinement.`);
        }
        if (!Bun.which('codex')) throw new Error('codex is not on the hub\'s PATH.');
      },
      cmd: (c) => ({
          // The real path: Codex re-executes itself inside Seatbelt, which will not exec through a symlink.
          argv: [realBin('codex'), 'exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
            '--strict-config', '--color', 'never', '-C', c.dir, '-m', process.env.GTTT_CODEX_MODEL || 'gpt-6-luna',
            '-c', 'model_reasoning_effort="low"',
            '-c', 'default_permissions="gttt"',
            '-c', 'permissions.gttt.filesystem={":minimal"="read", ":slash_tmp"="deny", ":tmpdir"="deny", ":workspace_roots"={"."="read"}}',
            '-c', 'permissions.gttt.network.enabled=false',
            '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
            '-c', 'shell_environment_policy.inherit="core"', '-c', 'history.persistence="none"',
            '-c', 'agents.enabled=false', '-c', 'skills.include_instructions=false', '-c', 'skills.bundled.enabled=false',
            ...['hooks', 'apps', 'plugins', 'remote_plugin', 'multi_agent', 'browser_use', 'browser_use_external', 'computer_use',
              'image_generation', 'skill_mcp_dependency_install', 'memories', 'tool_suggest', 'goals'].flatMap((f) => ['--disable', f]),
            '-c', `developer_instructions=${JSON.stringify(c.system)}`, // a JSON string is a valid TOML string
            '-o', c.out, '-'],
          stdin: c.question,
      }),
      answer: (out, c) => (existsSync(c.out) ? readFileSync(c.out, 'utf8') : out),
    },
    connect: (shim) => ['codex', 'mcp', 'add', 'gttt', '--', ...shim],
  },
  // Gemini CLI 0.10: a system-scope settings file leaves four read tools (they refuse paths outside the workspace;
  // glob stays off because it lists names anywhere on disk) and turns off MCP, extensions and the settings that run
  // shell commands. A per-run trusted-folders file marks the checkout DO_NOT_TRUST, so its .gemini config and .env
  // are ignored. Confinement verified 2026-12-09 against a fake model API; real answers untested (the account here
  // needs GOOGLE_CLOUD_PROJECT). NO_BROWSER stops an expired login from opening a browser from the hub.
  gemini: {
    label: 'Gemini CLI', name: 'Juno', where: 'local', bin: 'gemini', web: { url: 'https://gemini.google.com', label: 'Gemini' },
    summon: {
      prepare: (c) => {
        geminiChecked ??= geminiCheck();
        mkdirSync(join(dirname(c.dir), 'gemini'), { recursive: true });
        writeFileSync(join(dirname(c.dir), 'gemini', 'system-settings.json'), JSON.stringify(GEMINI_SETTINGS));
        writeFileSync(join(dirname(c.dir), 'gemini', 'system-defaults.json'), '{}');
        writeFileSync(`${c.dir}.trust.json`, JSON.stringify({ [realpathSync(c.dir)]: 'DO_NOT_TRUST' })); // exact realpath, or it counts as trusted
      },
      cmd: (c) => ({
        argv: ['gemini', '-m', process.env.GTTT_GEMINI_MODEL || 'gemini-2.5-flash', '-o', 'json', '--approval-mode', 'default',
          '--allowed-mcp-server-names', '__gttt_none__', '-e', 'none'],
        env: {
          GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(dirname(c.dir), 'gemini', 'system-settings.json'),
          GEMINI_CLI_SYSTEM_DEFAULTS_PATH: join(dirname(c.dir), 'gemini', 'system-defaults.json'),
          GEMINI_CLI_TRUSTED_FOLDERS_PATH: `${c.dir}.trust.json`,
          GEMINI_SYSTEM_MD: '0', GEMINI_WRITE_SYSTEM_MD: '0', NO_BROWSER: 'true',
        },
        // On stdin, system text first: a question in argv could be read as flags, and input starting with / runs a command.
        stdin: `${c.system}\n\n---\nQuestion:\n${c.question}\n`,
      }),
      answer: (out, _c, err) => {
        let j: any;
        try { j = JSON.parse(out); } catch {
          // On failure stdout is empty and stderr ends with {"error": {type, message, code}}.
          const i = err.lastIndexOf('{\n  "error"') >= 0 ? err.lastIndexOf('{\n  "error"') : err.lastIndexOf('{"error"');
          try { j = JSON.parse(err.slice(i)); } catch { throw new Error('Gemini CLI printed no answer'); }
        }
        if (j.error) throw new Error(String(j.error.message ?? j.error.type ?? 'Gemini CLI reported an error').slice(0, 200));
        return String(j.response ?? '');
      },
      after: (c) => {
        rmSync(`${c.dir}.trust.json`, { force: true });
        // 0.10 always saves the chat (question, files read, answer) under ~/.gemini/tmp/<sha256(cwd)>.
        for (const d of new Set([c.dir, existsSync(c.dir) ? realpathSync(c.dir) : c.dir])) {
          rmSync(join(homedir(), '.gemini', 'tmp', createHash('sha256').update(d).digest('hex')), { recursive: true, force: true });
        }
      },
    },
    connect: (shim) => ['gemini', 'mcp', 'add', '-s', 'user', 'gttt', ...shim], // 0.10 drops args after --
  },
  // Hermes: no workspace worker (its file tools read outside the checkout and can write). Summoning Hermes itself
  // works with toolsets cut to none, but runs on the real ~/.hermes, which starts its gateway (messaging, cron); not
  // built. Instead it is a standing mailbox resident: its sessions, or a Hermes cron job, check the gttt inbox.
  hermes: {
    label: 'Hermes', name: 'Otis', where: 'local', bin: 'hermes', standing: { readsUntrusted: true },
    why: 'Its file tools read outside a folder and can write, so it answers from its own mailbox instead.',
    connect: (shim) => ['hermes', 'mcp', 'add', 'gttt', '--command', shim[0]!, '--args', ...shim.slice(1)], // --args last
    connectStdin: 'Y\n', // "Enable all 4 tools?"
  },
  // Grok Build CLI: not signed in during its spike, so no worker yet (docs/05 section 8). It also imports
  // ~/.claude.json's MCP servers; its own `gttt` entry wins, so connect it even if Claude Code has one.
  // Every CLI without a worker gets a mailbox, so anyone can ask it; its sessions answer when you next use them.
  // reads_untrusted: these have web or unknown tools, so their replies reach other assistants as the reader's summary.
  grok: {
    label: 'Grok', name: 'Tavi', where: 'local', bin: 'grok', web: { url: 'https://grok.com', label: 'Grok' },
    standing: { readsUntrusted: true }, why: 'Not checked yet as a read-only copy (it needs a signed-in test), so it answers from its mailbox.',
    connect: (shim) => ['grok', 'mcp', 'add', '--scope', 'user', 'gttt', '--', ...shim],
  },
  // OpenCode 1.18: its permission engine leaves read, grep, glob and list, denied outside the checkout. HOME and
  // XDG_CONFIG_HOME point at empty hub-owned folders, so the user's MCP servers, plugins and tools never load. Its
  // second config loader imports .opencode/plugin code whatever the flags say, so cleanCheckout's deletion of
  // .opencode and opencode.json(c) is load-bearing, and so is dropping outward symlinks (paths are checked as strings).
  // No default model: the only free ones may train on what they are sent, so you choose (GTTT_OPENCODE_MODEL).
  // Spike: 2026-12-09, opencode 1.18.32.
  opencode: {
    label: 'OpenCode', name: 'Ivo', where: 'local', bin: 'opencode',
    needs: () => process.env.GTTT_OPENCODE_MODEL ? null : 'pick its model first: export GTTT_OPENCODE_MODEL=provider/model in your shell (see opencode models)',
    summon: {
      prepare: (c) => {
        if (!process.env.GTTT_OPENCODE_MODEL) throw new Error('Set GTTT_OPENCODE_MODEL (provider/model, from `opencode models`) where the hub runs. The free opencode/* models may use what they are sent for training, so gttt does not pick one for you.');
        for (const f of ['opencode.json', 'opencode.jsonc']) {
          if (existsSync(join('/Library/Application Support/opencode', f))) throw new Error('A managed OpenCode config exists; it outranks the worker\'s settings.');
        }
        for (const d of ['home', 'config', 'state']) mkdirSync(join(dirname(c.dir), 'opencode', d), { recursive: true });
      },
      cmd: (c) => {
        const w = join(dirname(c.dir), 'opencode'), real = homedir();
        const data = process.env.XDG_DATA_HOME || join(real, '.local', 'share'); // auth.json lives here: keep the real one
        const perm = {
          '*': 'deny', read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny' }, grep: 'allow', glob: 'allow', list: 'allow',
          // Exactly this entry, or opencode allows reading the user's own sessions' saved tool output.
          external_directory: { '*': 'deny', [`${data}/opencode/tool-output/*`]: 'deny' },
        };
        const config = {
          share: 'disabled', autoupdate: false, snapshot: false, lsp: false, formatter: false, mcp: {}, plugin: [], instructions: [],
          default_agent: 'gttt', permission: perm,
          // Config strings get {env:..} and {file:..} substitution: no braces from anywhere into it.
          agent: { gttt: { mode: 'primary', description: 'gttt read-only worker', prompt: c.system.replace(/[{}]/g, ''), permission: perm, steps: 25 } },
        };
        return {
          argv: ['opencode', 'run', '--pure', '--format', 'json', '--agent', 'gttt', '-m', process.env.GTTT_OPENCODE_MODEL ?? ''],
          env: {
            PWD: c.dir, // run uses $PWD, not the process cwd
            HOME: join(w, 'home'), XDG_CONFIG_HOME: join(w, 'config'), XDG_STATE_HOME: join(w, 'state'),
            XDG_DATA_HOME: data, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME || join(real, '.cache'),
            OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
            OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_PURE: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1',
            OPENCODE_DB: ':memory:', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_SHARE: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
            // Inherited ones could add a config dir with tool code, or re-enable bash.
            OPENCODE_CONFIG: '', OPENCODE_CONFIG_DIR: '', OPENCODE_PERMISSION: '', OPENCODE_TUI_CONFIG: '',
          },
          stdin: c.question, // stdin is not substituted; config is
        };
      },
      // JSONL: an error line, or the text parts of the last message (earlier ones are chatter).
      answer: (out) => {
        const lines = out.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        const err = lines.find((l: any) => l.type === 'error');
        if (err) throw new Error(String(err.error?.data?.message ?? err.error?.name ?? 'OpenCode reported an error').slice(0, 200));
        const texts = lines.filter((l: any) => l.type === 'text' && l.part?.text);
        const last = texts.at(-1)?.part.messageID;
        return texts.filter((l: any) => l.part.messageID === last).map((l: any) => l.part.text).join('\n');
      },
    },
    connect: (shim) => ['opencode', 'mcp', 'add', 'gttt', '--', ...shim],
  },
  // Cursor Agent: no worker. Print mode can write, --mode ask's sandbox reads the whole disk, and user and project
  // hooks (its own and Claude Code's) load with no switch to turn them off. Cursor and cursor-agent share mcp.json.
  cursor: {
    label: 'Cursor', name: 'Kit', where: 'local', bin: 'cursor-agent', web: { url: 'https://cursor.com/agents', label: 'Cursor agents' },
    standing: { readsUntrusted: true }, why: 'Its read-only mode still reads your whole disk and its hooks cannot be turned off, so it answers from its mailbox.',
    json: { file: '~/.cursor/mcp.json', key: 'mcpServers' },
  },
  'claude-desktop': {
    label: 'Claude Desktop', name: 'Bram', where: 'local', web: { url: 'https://claude.ai', label: 'Claude.ai' }, bin: '/Applications/Claude.app',
    standing: { readsUntrusted: true }, why: 'A desktop app with no headless mode, so it answers from its mailbox.',
    json: { file: '~/Library/Application Support/Claude/claude_desktop_config.json', key: 'mcpServers' },
  },
  // Antigravity CLI 1.5 (agy): HOME is a hub-owned folder with only Library/Keychains linked in (its sign-in), so none
  // of the user's hooks, plugins, skills, permission grants or MCP servers load. A gttt agent whose only tool is
  // read_file (deny rules do not cover search_web, and the default set adds web search, images, schedules and
  // messages; manage_task, always present, only touches tasks this run started, and it can start none). Default mode,
  // where reads outside the workspace need an approval headless mode cannot give, so they fail and end the run (auto
  // mode, -p's default, allows them). Deny rules on writes, commands, URLs and MCP as a second layer. It runs .agents/
  // hooks and MCP servers and .agent/ skills with no trust prompt, so cleanCheckout's deletion of both is
  // load-bearing. read_file cannot list folders, so the file list comes with the question. It updates itself, so any
  // version but the spiked one is refused. Model: its own default (Gemini 4 Neon) unless GTTT_ANTIGRAVITY_MODEL (from
  // `agy models`). Spike: 2026-12-10, agy 1.5.28.
  antigravity: {
    label: 'Antigravity', name: 'Vega', where: 'local', bin: 'agy',
    connect: (shim) => ['agy', 'mcp', 'add', 'gttt', '--', ...shim], // flags before the name, -- before the command
    summon: {
      prepare: (c) => {
        const v = Bun.spawnSync(['agy', '--version']).stdout.toString().trim();
        if (!v.startsWith('1.5.')) throw new Error(`Antigravity CLI ${v || '(not found)'} is not 1.5.x, the version whose worker confinement was checked. Re-run its spike (docs/05 section 8) first.`);
        const h = `${c.dir}.agy`; // outside the checkout, so the worker cannot read it
        mkdirSync(join(h, 'Library'), { recursive: true });
        symlinkSync(join(homedir(), 'Library', 'Keychains'), join(h, 'Library', 'Keychains'));
        mkdirSync(join(h, '.gemini', 'config', 'agents'), { recursive: true });
        writeFileSync(join(h, '.gemini', 'config', 'agents', 'gttt.md'), AGY_AGENT);
        writeFileSync(join(h, '.gemini', 'config', 'config.json'), JSON.stringify({ plugins: { swarm: { enabled: false } } }));
      },
      cmd: (c) => {
        const files = Bun.spawnSync(['git', '-C', c.dir, 'ls-files', '-z']).stdout.toString().split('\0')
          .filter((f) => f && existsSync(join(c.dir, f))).join('\n').slice(0, 40_000);
        return {
          argv: ['agy', '--agent', 'gttt', '--disable-slash-commands', '--input-format', 'stream-json', '--output-format', 'stream-json',
            '--settings', JSON.stringify(AGY_SETTINGS), '--print-timeout', '210s',
            ...(process.env.GTTT_ANTIGRAVITY_MODEL ? ['--model', process.env.GTTT_ANTIGRAVITY_MODEL] : [])],
          env: { HOME: `${c.dir}.agy`, XDG_CONFIG_HOME: join(`${c.dir}.agy`, '.config'), ANTIGRAVITY_PERM_GRANTS: '' },
          // One JSON line on stdin, system text first: never argv, never a leading /.
          stdin: JSON.stringify({ event: 'user', message: { content: `${c.system}\n\nFiles in the checkout:\n${files}\n\n---\nQuestion:\n${c.question}` } }) + '\n',
        };
      },
      answer: (out, _c, err) => {
        const line = out.split('\n').reverse().find((l) => l.startsWith('{"event":"result"'));
        if (!line) throw new Error('Antigravity printed no answer');
        const r = JSON.parse(line).result;
        if (r.status !== 'SUCCESS') throw new Error(String(r.error || r.status).slice(0, 200));
        if (!String(r.response).trim() && /auto-denied/.test(err)) throw new Error('It tried something a read-only worker may not do, so Antigravity stopped without an answer.');
        return String(r.response).replace(/file:\/\//g, '');
      },
      after: (c) => rmSync(`${c.dir}.agy`, { recursive: true, force: true }), // unlinks Keychains, never follows it (pinned in a test)
    },
  },
  chatgpt: { label: 'ChatGPT', name: 'Wren', where: 'outside', web: { url: 'https://chatgpt.com', label: 'ChatGPT' } },
  'claude-ai': { label: 'Claude.ai', name: 'Bram', where: 'outside', web: { url: 'https://claude.ai', label: 'Claude.ai' } },
};

export const AGY_SETTINGS = {
  agentMode: '', toolPermission: 'request-review', allowNonWorkspaceAccess: false, enableTerminalSandbox: true,
  disableSlashCommands: true, artifactReviewPolicy: 'always-proceed',
  permissions: { deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] },
};
export const AGY_AGENT = '---\nname: gttt\ndescription: gttt read-only worker. Answers a question about the repository in its working directory by reading files.\n' +
  'tools:\n  - read_file\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\n---\n' +
  'You are a read-only worker for gttt. Read files in your working directory to answer the question you are given.\n';

export const shortOf = (runtime: string) => RUNTIMES[runtime]?.short ?? runtime;
export const labelOf = (runtime: string) => RUNTIMES[runtime]?.label ?? runtime;
export const summonable = () => Object.keys(RUNTIMES).filter((k) => RUNTIMES[k]!.summon);

// Every assistant on the same footing, for the person to choose from: what it is, whether it is on this machine,
// and how it answers (a fresh read-only copy of a folder, or its own mailbox). Mission Control and `gttt connect`
// both read this. installed is null for outside assistants.
export type Assistant = { id: string; label: string; name: string; where: 'local' | 'outside'; installed: boolean | null;
  worker: boolean; mailbox: boolean; why: string | null; needs: string | null; web: { url: string; label: string } | null };
let seen: { at: number; list: Assistant[] } | null = null;
export function assistants(): Assistant[] {
  if (seen && Date.now() - seen.at < 60_000) return seen.list; // a PATH scan per CLI; installs are rare
  const list = Object.entries(RUNTIMES).map(([id, r]) => ({
    id, label: r.label, name: r.name, where: r.where,
    installed: r.where === 'outside' ? null : !!r.bin && (!!Bun.which(r.bin) || existsSync(r.bin)),
    worker: !!r.summon, mailbox: !r.summon, why: r.summon ? null : r.why ?? null, needs: r.needs?.() ?? null, web: r.web ?? null,
  }));
  seen = { at: Date.now(), list };
  return list;
}

// Project files in a checkout that can add tools, MCP servers, hooks, commands or plugins to some CLI.
// The worker deletes them from its throwaway checkout before running; instructions files (CLAUDE.md, AGENTS.md) stay.
export const AGENT_CONFIG = ['.claude', '.mcp.json', '.codex', '.gemini', '.cursor', '.opencode', 'opencode.json', 'opencode.jsonc', '.grok', '.hermes', '.agents', '.agent', '.antigravity', '.antigravitycli', '.claude-plugin', '.vscode'];
