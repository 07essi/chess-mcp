import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { listLegalMoves, resolveMove } from '../server/move-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('resolveMove handles SAN and UCI against exact FEN', () => {
  const startFen = new Chess().fen();
  const sanMove = resolveMove('e4', { fen: startFen, fenQuality: 'exact' });
  assert.equal(sanMove.from, 'e2');
  assert.equal(sanMove.to, 'e4');
  assert.equal(sanMove.san, 'e4');
  assert.equal(sanMove.uci, 'e2e4');

  const uciMove = resolveMove('g1f3', { fen: startFen, fenQuality: 'exact' });
  assert.equal(uciMove.from, 'g1');
  assert.equal(uciMove.to, 'f3');
  assert.equal(uciMove.san, 'Nf3');

  assert.throws(
    () => resolveMove('e5', { fen: startFen, fenQuality: 'exact' }),
    /Illegal move/
  );
});

test('resolveMove infers castling rights on DOM-reconstructed FEN', () => {
  const domFen = 'rnbqk2r/pppp1ppp/5n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w - - 0 1';
  const castle = resolveMove('O-O', { fen: domFen, fenQuality: 'dom' });
  assert.equal(castle.from, 'e1');
  assert.equal(castle.to, 'g1');
  assert.equal(castle.san, 'O-O');
});

test('listLegalMoves returns all starting moves', () => {
  const startFen = new Chess().fen();
  const info = listLegalMoves(startFen, 'exact');
  assert.equal(info.turn, 'white');
  assert.equal(info.moves.length, 20);
});

test('MCP server supports suggest_move, make_move, Streamable HTTP, and multi-client sharing', async () => {
  const port = 18765 + Math.floor(Math.random() * 1000);
  const transport1 = new StdioClientTransport({
    command: 'node',
    args: [path.join(ROOT_DIR, 'server', 'mcp-server.js')],
    env: {
      ...process.env,
      CHESS_MCP_PORT: String(port)
    }
  });

  const client1 = new Client({ name: 'test-client-1', version: '1.0.0' });
  await client1.connect(transport1);

  let client2 = null;
  let httpClient = null;
  let ws = null;

  try {
    const toolsResult = await client1.listTools();
    const toolNames = toolsResult.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      'clear_suggestion',
      'get_board_state',
      'get_connection_status',
      'get_legal_moves',
      'make_move',
      'reset_board',
      'suggest_move'
    ]);

    const disconnectedRes = await client1.callTool({ name: 'get_connection_status', arguments: {} });
    const disconnectedJson = JSON.parse(disconnectedRes.content[0].text);
    assert.equal(disconnectedJson.connected, false);

    // Connect simulated Chrome extension
    const simChess = new Chess();
    let activeSuggestion = null;
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    ws.send(JSON.stringify({ type: 'hello', version: '1.1.0' }));

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.action === 'ping') {
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: { tabId: 1, title: 'Chess.com', url: 'https://www.chess.com/analysis', adapter: 'chesscom' }
          })
        );
      } else if (msg.action === 'get_board_state') {
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: {
              adapter: 'chesscom',
              fen: simChess.fen(),
              fenQuality: 'exact',
              turn: simChess.turn(),
              orientation: 'white'
            }
          })
        );
      } else if (msg.action === 'suggest_move') {
        activeSuggestion = msg.payload;
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: { suggested: true, ...msg.payload }
          })
        );
      } else if (msg.action === 'clear_suggestion') {
        activeSuggestion = null;
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: { cleared: true }
          })
        );
      } else if (msg.action === 'make_move') {
        activeSuggestion = null;
        const applied = simChess.move({
          from: msg.payload.from,
          to: msg.payload.to,
          promotion: msg.payload.promotion || 'q'
        });
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: {
              adapter: 'chesscom',
              fen: simChess.fen(),
              turn: simChess.turn(),
              lastMove: applied.san
            }
          })
        );
      } else if (msg.action === 'reset_board') {
        simChess.reset();
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: { adapter: 'chesscom', fen: simChess.fen(), turn: simChess.turn() }
          })
        );
      }
    });

    await new Promise((r) => setTimeout(r, 80));

    // Suggest a move via primary stdio client
    const suggestRes = await client1.callTool({
      name: 'suggest_move',
      arguments: { move: 'e4', reason: 'Control the center', evaluation: '+0.3' }
    });
    const suggestJson = JSON.parse(suggestRes.content[0].text);
    assert.equal(suggestJson.suggested, true);
    assert.equal(suggestJson.move.uci, 'e2e4');
    assert.equal(activeSuggestion.reason, 'Control the center');

    // Second stdio MCP client on the SAME port shares the bridge without EADDRINUSE
    const transport2 = new StdioClientTransport({
      command: 'node',
      args: [path.join(ROOT_DIR, 'server', 'mcp-server.js')],
      env: {
        ...process.env,
        CHESS_MCP_PORT: String(port)
      }
    });
    client2 = new Client({ name: 'test-client-2', version: '1.0.0' });
    await client2.connect(transport2);

    const sharedStatus = await client2.callTool({ name: 'get_connection_status', arguments: {} });
    const sharedStatusJson = JSON.parse(sharedStatus.content[0].text);
    assert.equal(sharedStatusJson.connected, true);
    assert.equal(sharedStatusJson.activeBoardTab.adapter, 'chesscom');

    // Streamable HTTP MCP client connects to http://127.0.0.1:<port>/mcp
    const httpTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    httpClient = new Client({ name: 'test-http-client', version: '1.0.0' });
    await httpClient.connect(httpTransport);

    const httpMove = await httpClient.callTool({ name: 'make_move', arguments: { move: 'e4' } });
    const httpMoveJson = JSON.parse(httpMove.content[0].text);
    assert.equal(httpMoveJson.executed, true);
    assert.equal(httpMoveJson.boardAfter.turn, 'b');

    const illegal = await client1.callTool({ name: 'make_move', arguments: { move: 'Ke8' } });
    assert.equal(illegal.isError, true);

    const resetRes = await client1.callTool({ name: 'reset_board', arguments: {} });
    const resetJson = JSON.parse(resetRes.content[0].text);
    assert.equal(resetJson.fen, new Chess().fen());

    // Verify /api/ask-ai queries an OpenAI-compatible AI and pushes suggest_move to extension
    const mockAiServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  move: 'Nf3',
                  evaluation: '+0.2',
                  reason: 'Develop knight toward center'
                })
              }
            }
          ]
        })
      );
    });
    await new Promise((resolve) => mockAiServer.listen(0, '127.0.0.1', resolve));
    const aiPort = mockAiServer.address().port;

    try {
      const askRes = await fetch(`http://127.0.0.1:${port}/api/ask-ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aiConfig: {
            provider: 'custom',
            baseUrl: `http://127.0.0.1:${aiPort}/v1`,
            model: 'mock-chess-ai'
          }
        })
      });
      const askJson = await askRes.json();
      assert.equal(askRes.status, 200);
      assert.equal(askJson.ok, true);
      assert.equal(askJson.suggestion.san, 'Nf3');
      assert.equal(askJson.suggestion.uci, 'g1f3');
      assert.equal(activeSuggestion.san, 'Nf3');

      // Now verify execute: true plays the move on the board automatically
      const execRes = await fetch(`http://127.0.0.1:${port}/api/ask-ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          execute: true,
          aiConfig: {
            provider: 'custom',
            baseUrl: `http://127.0.0.1:${aiPort}/v1`,
            model: 'mock-chess-ai'
          }
        })
      });
      const execJson = await execRes.json();
      assert.equal(execRes.status, 200);
      assert.equal(execJson.ok, true);
      assert.equal(execJson.executed, true);
      assert.equal(execJson.boardAfter.lastMove, 'Nf3');
      assert.equal(execJson.boardAfter.turn, 'b');
    } finally {
      await new Promise((resolve) => mockAiServer.close(resolve));
    }
  } finally {
    if (ws) ws.close();
    if (httpClient) await httpClient.close().catch(() => {});
    if (client2) await client2.close().catch(() => {});
    await client1.close().catch(() => {});
  }
});
