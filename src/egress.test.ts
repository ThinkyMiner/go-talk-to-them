import { expect, test } from 'bun:test';
import { egress, scrub } from './egress';

test('known secret shapes are redacted', () => {
  const cases: [string, string][] = [
    ['key AKIAIOSFODNN7EXAMPLE here', 'AWS key'],
    ['ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', 'GitHub token'],
    ['sk-ant-api03-' + 'x'.repeat(30), 'Anthropic key'],
    ['sk-proj-' + 'Ab3'.repeat(10), 'OpenAI key'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----', 'private key'],
    ['postgres://app:s3cretpw@db.internal:5432/billing', 'URL password'],
    ['DB_PASSWORD="hunter22"', 'assigned secret'],
    ['STRIPE_WEBHOOK_SECRET=whsec9f8a7b6c5d4e', 'assigned secret'],
  ];
  for (const [input, kind] of cases) {
    const r = scrub(input);
    expect(r.scrubbed).toContain(kind);
    expect(r.text).toContain('[redacted');
  }
  expect(scrub('DB_PASSWORD="hunter22"').text).toBe('DB_PASSWORD="[redacted]"');
});

test('ordinary code and ids survive', () => {
  const code = [
    'function sign(apiKey: string, token = req.headers.authorization) {}',
    'commit 3f2c1e9b7a6d5c4b3a2918f7e6d5c4b3a2918f7e',
    'id 9b2f6c1e-4d3a-4b8e-9f7a-1c2d3e4f5a6b',
    'See src/webhooks/dedupe.ts, function isDuplicate(eventId).',
  ].join('\n');
  const r = scrub(code);
  expect(r.scrubbed).toEqual([]);
  expect(r.text).toBe(code);
});

test('high-entropy tokens without a known shape are redacted', () => {
  expect(scrub('x9Kq2LmZ8vB4nR7tY1wE5uI3oP6aS0dFgHjK').scrubbed).toContain('high-entropy string');
});

test('letters are capped at 16 KB', () => {
  const r = egress('a '.repeat(20000));
  expect(r.bytes).toBeLessThanOrEqual(16 * 1024);
  expect(r.scrubbed).toContain('cut to 16 KB');
});
