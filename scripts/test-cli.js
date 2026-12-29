#!/usr/bin/env node
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function main() {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(ROOT_DIR, 'server', 'mcp-server.js')]
  });

  const client = new Client({ name: 'chess-mcp-test-cli', version: '1.0.0' });
  await client.connect(transport);

  console.log('Chess MCP Test CLI started.');
  console.log('Commands: status | board | legal | suggest <SAN/UCI> [reason] | clear | move <SAN/UCI> | reset | help | exit');
  console.log('Tip: you can also type a move directly, e.g. "e4" or "Nf3".\n');

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: 'chess-mcp> '
  });

  rl.prompt();

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      return;
    }

    const [cmd, ...rest] = trimmed.split(/\s+/);
    const lower = cmd.toLowerCase();

    try {
      if (lower === 'exit' || lower === 'quit') {
        rl.close();
        return;
      }

      if (lower === 'help') {
        console.log('Commands: status | board | legal | suggest <SAN/UCI> [reason] | clear | move <SAN/UCI> | reset | exit');
      } else if (lower === 'status') {
        const res = await client.callTool({ name: 'get_connection_status', arguments: {} });
        console.log(res.content[0].text);
      } else if (lower === 'board') {
        const res = await client.callTool({ name: 'get_board_state', arguments: { includeLegalMoves: false } });
        console.log(res.content[0].text);
      } else if (lower === 'legal') {
        const res = await client.callTool({ name: 'get_legal_moves', arguments: {} });
        const parsed = JSON.parse(res.content[0].text);
        console.log(`Turn: ${parsed.turn} | Moves (${parsed.moves.length}): ${parsed.moves.map((m) => m.san).join(', ')}`);
      } else if (lower === 'suggest') {
        const [moveArg, ...reasonParts] = rest;
        const res = await client.callTool({
          name: 'suggest_move',
          arguments: { move: moveArg || '', reason: reasonParts.join(' ') || undefined }
        });
        console.log(res.content[0].text);
      } else if (lower === 'clear') {
        const res = await client.callTool({ name: 'clear_suggestion', arguments: {} });
        console.log(res.content[0].text);
      } else if (lower === 'reset') {
        const res = await client.callTool({ name: 'reset_board', arguments: {} });
        console.log(res.content[0].text);
      } else {
        const moveText = lower === 'move' ? rest.join(' ') : trimmed;
        const res = await client.callTool({ name: 'make_move', arguments: { move: moveText } });
        console.log(res.content[0].text);
      }
    } catch (err) {
      console.error('Error:', err.message);
    }

    rl.prompt();
  });

  rl.on('close', async () => {
    await client.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
