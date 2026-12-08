// What may leave this machine (doc 04, 7.2) passes through here: secret scrub, size cap.
// ponytail: patterns plus an entropy check catch the common leaks, not every secret; the record in
// Mission Control ("left this machine") is the backstop.

export const LETTER_CAP = 16 * 1024;

const PATTERNS: [string, RegExp][] = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['AWS key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['Stripe key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ['OpenAI key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g],
  ['Google key', /\bAIza[0-9A-Za-z_-]{35}/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
];

// password = "hunter22", API_KEY: abc123def456, token='...'
const ASSIGNMENT =
  /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_]*)(["']?\s*[:=]\s*)(["'])?([^\s"'`,;]+)\3?/gi;

const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@/gi;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

export function scrub(input: string): { text: string; scrubbed: string[] } {
  const found = new Set<string>();
  let text = input;
  for (const [kind, re] of PATTERNS) {
    text = text.replace(re, () => (found.add(kind), `[redacted ${kind}]`));
  }
  text = text.replace(URL_CREDENTIALS, (_m, scheme) => (found.add('URL password'), `${scheme}[redacted]@`));
  text = text.replace(ASSIGNMENT, (m, name, sep, quote, value) => {
    // A quoted value, or a token-like unquoted one with a digit, is treated as a secret.
    // `apiKey: string` and `token = req.headers.x` are code, and stay.
    const secret = quote ? value.length >= 6 : /^[A-Za-z0-9+/_=-]{8,}$/.test(value) && /\d/.test(value);
    if (!secret || value.startsWith('[redacted')) return m;
    found.add('assigned secret');
    return `${name}${sep}${quote ?? ''}[redacted]${quote ?? ''}`;
  });
  // Long random-looking tokens. Hex tops out at 4 bits a character, so commit hashes and UUIDs stay.
  text = text.replace(/[A-Za-z0-9+/_=-]{32,}/g, (tok) => {
    if (!/\d/.test(tok) || !/[a-z]/.test(tok) || !/[A-Z]/.test(tok) || entropy(tok) < 4.5) return tok;
    found.add('high-entropy string');
    return '[redacted high-entropy string]';
  });
  return { text, scrubbed: [...found] };
}

export function egress(input: string): { text: string; scrubbed: string[]; bytes: number } {
  let { text, scrubbed } = scrub(input);
  const enc = new TextEncoder();
  if (enc.encode(text).length > LETTER_CAP) {
    text = new TextDecoder().decode(enc.encode(text).slice(0, LETTER_CAP - 40)).replace(/�$/, '') + '\n[cut at 16 KB by gttt]';
    scrubbed = [...scrubbed, 'cut to 16 KB'];
  }
  return { text, scrubbed, bytes: enc.encode(text).length };
}
