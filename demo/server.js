#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEMO_HOST = process.env.CHESS_DEMO_HOST || '127.0.0.1';
const DEMO_PORT = Number(process.env.CHESS_DEMO_PORT || 8766);

const ROUTES = {
  '/': { file: path.join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' },
  '/index.html': { file: path.join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' },
  '/app.js': { file: path.join(__dirname, 'app.js'), type: 'application/javascript; charset=utf-8' },
  '/vendor/chess.js': {
    file: path.join(ROOT_DIR, 'node_modules', 'chess.js', 'dist', 'esm', 'chess.js'),
    type: 'application/javascript; charset=utf-8'
  }
};

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const route = ROUTES[urlPath];
  if (!route) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  try {
    const content = await fs.readFile(route.file);
    res.writeHead(200, { 'Content-Type': route.type });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Failed to read asset: ${err.message}`);
  }
});

server.listen(DEMO_PORT, DEMO_HOST, () => {
  console.log(`Practice chessboard running at http://${DEMO_HOST}:${DEMO_PORT}`);
});
