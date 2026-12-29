#!/usr/bin/env node
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { askAiForMove } from './ai-coach.js';
import { listLegalMoves, resolveMove } from './move-utils.js';

const HOST = process.env.CHESS_MCP_HOST || '127.0.0.1';
const PORT = Number(process.env.CHESS_MCP_PORT || 8765);
const REQUEST_TIMEOUT_MS = Number(process.env.CHESS_MCP_TIMEOUT_MS || 8000);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, mcp-session-id'
  });
  res.end(body);
}

/**
 * Primary HTTP + WebSocket bridge communicating with the Chrome extension
 * and serving Streamable HTTP MCP + shared local API endpoints.
 */
class ExtensionBridge {
  constructor(host, port) {
    this.host = host;
    this.port = port;
    this.httpServer = null;
    this.wss = null;
    this.sockets = new Map();
    this.lastWorkingSocket = null;
    this.pending = new Map();
  }

  start() {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ noServer: true });
      this.wss = wss;

      const httpServer = http.createServer((req, res) => {
        this.handleHttpRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        });
      });
      this.httpServer = httpServer;

      httpServer.on('upgrade', (request, socket, head) => {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      });

      const onStartupError = (err) => {
        reject(err);
      };
      httpServer.once('error', onStartupError);

      httpServer.listen(this.port, this.host, () => {
        httpServer.off('error', onStartupError);
        console.error(`[chess-mcp] Bridge listening on http://${this.host}:${this.port} (WS + /mcp)`);
        resolve();
      });

      wss.on('connection', (ws) => {
        console.error('[chess-mcp] Chrome extension connected.');
        this.sockets.set(ws, { connectedAt: new Date().toISOString() });

        ws.on('message', (data) => {
          this.handleWsMessage(ws, data);
        });

        ws.on('close', () => {
          this.sockets.delete(ws);
          if (this.lastWorkingSocket === ws) {
            this.lastWorkingSocket = null;
          }
          for (const [id, entry] of this.pending.entries()) {
            if (entry.ws === ws) {
              clearTimeout(entry.timer);
              entry.reject(new Error('Extension disconnected before responding.'));
              this.pending.delete(id);
            }
          }
          console.error('[chess-mcp] Chrome extension disconnected.');
        });

        ws.on('error', (err) => {
          console.error('[chess-mcp] WebSocket error:', err.message);
        });
      });

      wss.on('error', (err) => {
        console.error('[chess-mcp] WebSocket server error:', err.message);
      });
    });
  }

  async handleHttpRequest(req, res) {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, mcp-session-id'
      });
      res.end();
      return;
    }

    if (urlPath === '/mcp') {
      await this.handleMcpHttp(req, res);
      return;
    }

    if (urlPath === '/api/status' && req.method === 'GET') {
      sendJson(res, 200, await this.getStatusSnapshot());
      return;
    }

    if (urlPath === '/api/action' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!body?.action) {
        sendJson(res, 400, { ok: false, error: 'Missing "action" field.' });
        return;
      }
      try {
        const result = await this.request(body.action, body.payload || {});
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (urlPath === '/api/ask-ai' && req.method === 'POST') {
      const body = await readJsonBody(req);
      try {
        const boardState = await this.request('get_board_state');
        const suggestion = await askAiForMove(boardState, body?.aiConfig || body || {});
        if (body?.execute) {
          const boardAfter = await this.request('make_move', {
            from: suggestion.from,
            to: suggestion.to,
            promotion: suggestion.promotion,
            san: suggestion.san,
            uci: suggestion.uci
          });
          sendJson(res, 200, { ok: true, executed: true, suggestion, boardAfter });
        } else {
          await this.request('suggest_move', {
            from: suggestion.from,
            to: suggestion.to,
            promotion: suggestion.promotion,
            san: suggestion.san,
            uci: suggestion.uci,
            reason: suggestion.reason,
            evaluation: suggestion.evaluation
          });
          sendJson(res, 200, { ok: true, executed: false, suggestion, boardState });
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  }

  async handleMcpHttp(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed. Use POST /mcp.' },
        id: null
      });
      return;
    }

    const body = await readJsonBody(req);
    const server = createChessMcpServer(this);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  handleWsMessage(ws, rawData) {
    let msg;
    try {
      msg = JSON.parse(rawData.toString());
    } catch {
      return;
    }

    if (msg.type === 'hello') {
      const existing = this.sockets.get(ws) || {};
      this.sockets.set(ws, {
        ...existing,
        extensionVersion: msg.version || 'unknown',
        userAgent: msg.userAgent || null
      });
      return;
    }

    if (msg.id && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);

      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Extension action failed.'));
      }
    }
  }

  getOpenSockets() {
    const open = [];
    for (const ws of this.sockets.keys()) {
      if (ws.readyState === 1) {
        open.push(ws);
      }
    }
    // Prefer the socket that last successfully handled a board request, then newest connections
    open.reverse();
    if (this.lastWorkingSocket && this.lastWorkingSocket.readyState === 1) {
      const idx = open.indexOf(this.lastWorkingSocket);
      if (idx > 0) {
        open.splice(idx, 1);
        open.unshift(this.lastWorkingSocket);
      }
    }
    return open;
  }

  isConnected() {
    return this.getOpenSockets().length > 0;
  }

  async getStatusSnapshot() {
    const open = this.getOpenSockets();
    const primary = open[0] || null;
    return {
      ok: true,
      connected: open.length > 0,
      connectedClients: open.length,
      wsUrl: `ws://${this.host}:${this.port}`,
      mcpHttpUrl: `http://${this.host}:${this.port}/mcp`,
      client: primary ? this.sockets.get(primary) || null : null
    };
  }

  requestSocket(ws, action, payload = {}) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for extension response to "${action}".`));
      }, REQUEST_TIMEOUT_MS);

      this.pending.set(id, { ws, resolve, reject, timer });
      ws.send(JSON.stringify({ id, action, payload }));
    });
  }

  async request(action, payload = {}) {
    const open = this.getOpenSockets();
    if (open.length === 0) {
      throw new Error(
        `Chrome extension is not connected to ws://${this.host}:${this.port}. Open Chrome/Brave, load the Chess MCP extension, and open a chessboard tab.`
      );
    }

    let lastErr = null;
    for (const ws of open) {
      try {
        const result = await this.requestSocket(ws, action, payload);
        this.lastWorkingSocket = ws;
        return result;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  close() {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Server shutting down.'));
      this.pending.delete(id);
    }
    for (const ws of this.sockets.keys()) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    this.lastWorkingSocket = null;
    const closes = [];
    if (this.wss) {
      closes.push(new Promise((resolve) => this.wss.close(() => resolve())));
    }
    if (this.httpServer) {
      closes.push(new Promise((resolve) => this.httpServer.close(() => resolve())));
    }
    return Promise.all(closes);
  }
}

/**
 * Fallback client used automatically when another chess-mcp instance
 * already owns the local bridge port, allowing multiple AIs to share one extension.
 */
class HttpBridgeClient {
  constructor(host, port) {
    this.host = host;
    this.port = port;
    this.baseUrl = `http://${host}:${port}`;
  }

  async getStatusSnapshot() {
    const res = await fetch(`${this.baseUrl}/api/status`);
    if (!res.ok) {
      throw new Error(`Shared bridge status check failed (${res.status}).`);
    }
    return res.json();
  }

  async request(action, payload = {}) {
    const res = await fetch(`${this.baseUrl}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Shared bridge action "${action}" failed (${res.status}).`);
    }
    return data.result;
  }

  close() {
    return Promise.resolve();
  }
}

function textResponse(data) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2)
      }
    ]
  };
}

function errorResponse(err) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: err instanceof Error ? err.message : String(err)
      }
    ]
  };
}

export function createChessMcpServer(bridge) {
  const server = new McpServer({
    name: 'chess-mcp',
    version: '1.1.0'
  });

  server.registerTool(
    'get_connection_status',
    {
      title: 'Get Extension Connection Status',
      description: 'Check whether the Chrome/Brave extension is connected and whether a chessboard tab is active.',
      inputSchema: {}
    },
    async () => {
      try {
        const snap = await bridge.getStatusSnapshot();
        if (!snap.connected) {
          return textResponse({
            connected: false,
            wsUrl: snap.wsUrl,
            mcpHttpUrl: snap.mcpHttpUrl,
            hint: 'Make sure the Chess MCP Chrome extension is installed and enabled.'
          });
        }
        try {
          const tabInfo = await bridge.request('ping');
          return textResponse({
            connected: true,
            wsUrl: snap.wsUrl,
            mcpHttpUrl: snap.mcpHttpUrl,
            client: snap.client,
            activeBoardTab: tabInfo
          });
        } catch (err) {
          return textResponse({
            connected: true,
            wsUrl: snap.wsUrl,
            mcpHttpUrl: snap.mcpHttpUrl,
            client: snap.client,
            activeBoardTab: null,
            warning: err.message
          });
        }
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  server.registerTool(
    'get_board_state',
    {
      title: 'Get Chess Board State',
      description: 'Read the current chess position (FEN, turn, orientation, adapter, and legal moves) from the active browser chessboard tab (Chess.com, Lichess, or Practice board).',
      inputSchema: {
        includeLegalMoves: z
          .boolean()
          .optional()
          .default(true)
          .describe('Include all legal moves computed from the current FEN.')
      }
    },
    async ({ includeLegalMoves }) => {
      try {
        const state = await bridge.request('get_board_state');
        let legal = null;
        if (includeLegalMoves && state?.fen) {
          try {
            legal = listLegalMoves(state.fen, state.fenQuality || 'exact');
          } catch {
            legal = null;
          }
        }
        return textResponse({
          ...state,
          legalInfo: legal
        });
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  server.registerTool(
    'get_legal_moves',
    {
      title: 'Get Legal Chess Moves',
      description: 'List all legal chess moves in SAN and UCI notation for the current browser board or a supplied FEN.',
      inputSchema: {
        fen: z
          .string()
          .optional()
          .describe('Optional FEN string. If omitted, reads FEN from the connected browser board.')
      }
    },
    async ({ fen }) => {
      try {
        let targetFen = fen;
        let fenQuality = 'exact';
        if (!targetFen) {
          const state = await bridge.request('get_board_state');
          targetFen = state?.fen;
          fenQuality = state?.fenQuality || 'exact';
        }
        if (!targetFen) {
          throw new Error('Could not obtain a FEN from the active chessboard tab.');
        }
        return textResponse(listLegalMoves(targetFen, fenQuality));
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  server.registerTool(
    'suggest_move',
    {
      title: 'Suggest Move on Board',
      description: 'Highlight and draw an arrow for a suggested chess move on the active browser chessboard (Chess.com, Lichess, or Practice board) without clicking or auto-playing.',
      inputSchema: {
        move: z
          .string()
          .min(2)
          .describe('Suggested move in SAN (e.g. "Nf3", "O-O") or UCI (e.g. "g1f3", "e2e4").'),
        reason: z
          .string()
          .optional()
          .describe('Short explanation for why this move is strong.'),
        evaluation: z
          .string()
          .optional()
          .describe('Optional position evaluation string (e.g. "+0.6", "Equal", "M3").')
      }
    },
    async ({ move, reason, evaluation }) => {
      try {
        const boardState = await bridge.request('get_board_state');
        const resolved = resolveMove(move, boardState);
        const overlayResult = await bridge.request('suggest_move', {
          from: resolved.from,
          to: resolved.to,
          promotion: resolved.promotion,
          san: resolved.san,
          uci: resolved.uci,
          reason: reason || null,
          evaluation: evaluation || null
        });

        return textResponse({
          suggested: true,
          move: resolved,
          reason: reason || null,
          evaluation: evaluation || null,
          board: overlayResult
        });
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  server.registerTool(
    'clear_suggestion',
    {
      title: 'Clear Move Suggestion',
      description: 'Remove the currently displayed move suggestion arrow and highlight from the browser chessboard.',
      inputSchema: {}
    },
    async () => {
      try {
        const result = await bridge.request('clear_suggestion');
        return textResponse(result);
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  server.registerTool(
    'make_move',
    {
      title: 'Make Chess Move',
      description: 'Execute a chess move on the connected browser chessboard. Accepts SAN (e.g. "Nf3", "e4", "O-O") or UCI (e.g. "g1f3", "e2e4", "e7e8q").',
      inputSchema: {
        move: z
          .string()
          .min(2)
          .describe('Move in SAN (e.g. "Nf3", "O-O") or UCI (e.g. "e2e4", "e7e8q") notation.')
      }
    },
    async ({ move }) => {
      try {
        const boardState = await bridge.request('get_board_state');
        const resolved = resolveMove(move, boardState);
        const execResult = await bridge.request('make_move', {
          from: resolved.from,
          to: resolved.to,
          promotion: resolved.promotion,
          san: resolved.san,
          uci: resolved.uci
        });

        return textResponse({
          executed: true,
          move: resolved,
          boardAfter: execResult
        });
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  server.registerTool(
    'reset_board',
    {
      title: 'Reset Practice Board',
      description: 'Reset the board back to the starting chess position (supported on the built-in local practice board).',
      inputSchema: {}
    },
    async () => {
      try {
        const result = await bridge.request('reset_board');
        return textResponse(result);
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  return server;
}

async function main() {
  const httpOnly = process.argv.includes('--http');
  let bridge = new ExtensionBridge(HOST, PORT);

  try {
    await bridge.start();
  } catch (err) {
    if (!httpOnly && err?.code === 'EADDRINUSE') {
      console.error(
        `[chess-mcp] Port ${PORT} already active — sharing existing extension bridge via http://${HOST}:${PORT}`
      );
      bridge = new HttpBridgeClient(HOST, PORT);
    } else {
      throw err;
    }
  }

  if (httpOnly) {
    console.error(`[chess-mcp] Running in HTTP/WS bridge mode. Streamable MCP endpoint: http://${HOST}:${PORT}/mcp`);
    const shutdown = async () => {
      await bridge.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  const server = createChessMcpServer(bridge);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[chess-mcp] MCP stdio server ready.');

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  main().catch((err) => {
    console.error('[chess-mcp] Fatal error:', err);
    process.exit(1);
  });
}
