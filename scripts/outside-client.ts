// Stands in for an outside assistant (ChatGPT, Claude.ai) on the gate, so the gate can be tested
// without their accounts. It speaks MCP over streamable HTTP, as their connectors do.
//
//   bun scripts/outside-client.ts <connector-url> list
//   bun scripts/outside-client.ts <connector-url> roster
//   bun scripts/outside-client.ts <connector-url> ask '{"to":"Pip","question":"…","wait_seconds":5}'
//   bun scripts/outside-client.ts <connector-url> inbox '{"wait_seconds":30}'
//   bun scripts/outside-client.ts <connector-url> reply '{"ticket":"tkt_…","answer":"…"}'
//
// The connector URL comes from `gttt gate <name>`. Without a tunnel, use the local form it prints
// (http://127.0.0.1:7338/mcp/<secret>).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [url, tool, args = '{}'] = process.argv.slice(2);
if (!url || !tool) {
  console.error('usage: bun scripts/outside-client.ts <connector-url> <list|roster|ask|inbox|reply> [json-args]');
  process.exit(1);
}
const client = new Client({ name: 'gttt-outside-client', version: '0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
if (tool === 'list') {
  for (const t of (await client.listTools()).tools) console.log(`${t.name}: ${t.description}`);
} else {
  const res = await client.callTool({ name: tool, arguments: JSON.parse(args) }, undefined, { timeout: 90_000 });
  console.log((res.content as { text: string }[])[0]?.text);
}
await client.close();
