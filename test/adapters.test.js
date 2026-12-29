import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { Chess } from 'chess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function loadContentScriptWithDom(html) {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:8766/' });
  const { window } = dom;
  const listeners = [];

  // Polyfill PointerEvent if jsdom lacks it
  if (!window.PointerEvent) {
    window.PointerEvent = class PointerEvent extends window.MouseEvent {
      constructor(type, params = {}) {
        super(type, params);
        this.pointerId = params.pointerId || 1;
        this.pointerType = params.pointerType || 'mouse';
        this.isPrimary = Boolean(params.isPrimary);
      }
    };
  }

  const chromeMock = {
    runtime: {
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        }
      }
    }
  };

  const context = vm.createContext({
    window,
    document: window.document,
    CustomEvent: window.CustomEvent,
    MouseEvent: window.MouseEvent,
    PointerEvent: window.PointerEvent,
    chrome: chromeMock,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console
  });

  const code = await fs.readFile(path.join(ROOT_DIR, 'extension', 'content.js'), 'utf8');
  vm.runInContext(code, context);

  function sendMessage(message) {
    return new Promise((resolve) => {
      let responded = false;
      let anyAsync = false;
      for (const fn of listeners) {
        const asyncPending = fn(message, {}, (res) => {
          responded = true;
          resolve(res);
        });
        if (asyncPending) anyAsync = true;
        if (!asyncPending && responded) return;
      }
      if (!responded && !anyAsync) {
        resolve(undefined);
        return;
      }
      setTimeout(() => {
        if (!responded) resolve(undefined);
      }, 2000);
    });
  }

  return { dom, window, sendMessage };
}

test('content.js practiceAdapter reads FEN, applies move, and resets', async () => {
  const { window, sendMessage } = await loadContentScriptWithDom(
    '<!DOCTYPE html><body><div id="chess-mcp-board" data-chess-mcp-board="true"></div></body>'
  );

  const game = new Chess();
  const board = window.document.getElementById('chess-mcp-board');
  const sync = () => {
    board.dataset.fen = game.fen();
    board.dataset.turn = game.turn();
    board.dataset.orientation = 'white';
    board.dataset.moveCount = String(game.history().length);
    board.dataset.status = game.isGameOver() ? 'game_over' : 'active';
  };
  sync();

  board.addEventListener('chess-mcp:move', (ev) => {
    const { from, to, promotion } = ev.detail || {};
    if (game.move({ from, to, promotion: promotion || 'q' })) {
      sync();
    }
  });
  board.addEventListener('chess-mcp:reset', () => {
    game.reset();
    sync();
  });

  const ping = await sendMessage({ type: 'chess_mcp_ping' });
  assert.equal(ping.hasBoard, true);
  assert.equal(ping.adapter, 'practice');

  const state1 = await sendMessage({ type: 'chess_mcp_get_board_state' });
  assert.equal(state1.ok, true);
  assert.equal(state1.result.turn, 'w');
  assert.equal(state1.result.fenQuality, 'exact');

  const moved = await sendMessage({
    type: 'chess_mcp_make_move',
    payload: { from: 'e2', to: 'e4' }
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.result.turn, 'b');
  assert.ok(moved.result.fen.startsWith('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b'));

  const reset = await sendMessage({ type: 'chess_mcp_reset_board' });
  assert.equal(reset.ok, true);
  assert.equal(reset.result.fen, new Chess().fen());
});

test('content.js lichessAdapter reads pieces and dispatches square clicks', async () => {
  const { window, sendMessage } = await loadContentScriptWithDom(`
    <!DOCTYPE html>
    <body>
      <div class="cg-wrap orientation-white">
        <cg-board>
          <piece class="white king" style="transform: translate(200px, 350px);"></piece>
          <piece class="white pawn" style="transform: translate(200px, 300px);"></piece>
          <piece class="black king" style="transform: translate(200px, 0px);"></piece>
        </cg-board>
      </div>
      <l4x></l4x>
    </body>
  `);

  const cgBoard = window.document.querySelector('cg-board');
  cgBoard.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400 });

  const clicks = [];
  window.document.elementFromPoint = () => cgBoard;
  cgBoard.addEventListener('click', (e) => clicks.push({ x: e.clientX, y: e.clientY }));

  const ping = await sendMessage({ type: 'chess_mcp_ping' });
  assert.equal(ping.adapter, 'lichess');

  const state = await sendMessage({ type: 'chess_mcp_get_board_state' });
  assert.equal(state.ok, true);
  assert.equal(state.result.fen, '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');

  const moved = await sendMessage({
    type: 'chess_mcp_make_move',
    payload: { from: 'e2', to: 'e4' }
  });
  assert.equal(moved.ok, true);
  assert.equal(clicks.length, 2);
  // e2 -> col 4 (225px), row 6 (325px); e4 -> col 4 (225px), row 4 (225px)
  assert.deepEqual(clicks[0], { x: 225, y: 325 });
  assert.deepEqual(clicks[1], { x: 225, y: 225 });
});

test('content.js chessComAdapter reads pieces, turn, and flipped clicks', async () => {
  const { window, sendMessage } = await loadContentScriptWithDom(`
    <!DOCTYPE html>
    <body>
      <wc-chess-board class="flipped">
        <div class="piece wk square-51"></div>
        <div class="piece wp square-54"></div>
        <div class="piece bk square-58"></div>
        <div class="piece bp square-57"></div>
      </wc-chess-board>
      <wc-simple-move-list>
        <div class="node">e4</div>
      </wc-simple-move-list>
    </body>
  `);

  const board = window.document.querySelector('wc-chess-board');
  board.getBoundingClientRect = () => ({ left: 100, top: 100, width: 400, height: 400, right: 500, bottom: 500 });

  const clicks = [];
  window.document.elementFromPoint = () => board;
  board.addEventListener('click', (e) => clicks.push({ x: e.clientX, y: e.clientY }));

  const ping = await sendMessage({ type: 'chess_mcp_ping' });
  assert.equal(ping.adapter, 'chesscom');

  const state = await sendMessage({ type: 'chess_mcp_get_board_state' });
  assert.equal(state.ok, true);
  assert.equal(state.result.orientation, 'black');
  assert.equal(state.result.turn, 'b');
  assert.equal(state.result.fen, '4k3/4p3/8/8/4P3/8/8/4K3 b - - 0 1');

  const moved = await sendMessage({
    type: 'chess_mcp_make_move',
    payload: { from: 'e7', to: 'e5' }
  });
  assert.equal(moved.ok, true);
  assert.equal(clicks.length, 2);
  // Flipped orientation: e7 -> vx=3 (100+175=275), vy=6 (100+325=425); e5 -> vx=3 (275), vy=4 (100+225=325)
  assert.deepEqual(clicks[0], { x: 275, y: 425 });
  assert.deepEqual(clicks[1], { x: 275, y: 325 });

  // Verify suggestion arrow overlay renders on flipped board and clears cleanly
  const suggested = await sendMessage({
    type: 'chess_mcp_suggest_move',
    payload: { from: 'e7', to: 'e5', san: 'e5', uci: 'e7e5', reason: 'Contest center', evaluation: '0.0' }
  });
  assert.equal(suggested.ok, true);
  assert.equal(suggested.result.suggested, true);
  const overlay = window.document.getElementById('chess-mcp-suggestion-overlay');
  assert.ok(overlay);
  assert.equal(overlay.getAttribute('data-san'), 'e5');
  assert.ok(overlay.textContent.includes('AI: e5 (e7→e5)'));
  const rects = overlay.querySelectorAll('rect');
  assert.equal(rects.length, 2);
  // e7 on flipped board is vx=3, vy=6 -> x=300, y=600
  assert.equal(rects[0].getAttribute('x'), '300');
  assert.equal(rects[0].getAttribute('y'), '600');

  const cleared = await sendMessage({ type: 'chess_mcp_clear_suggestion' });
  assert.equal(cleared.ok, true);
  assert.equal(window.document.getElementById('chess-mcp-suggestion-overlay'), null);
});
