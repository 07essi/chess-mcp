import { Chess } from '/vendor/chess.js';

const FILES = 'abcdefgh';
const GLYPHS = {
  wp: '♙', wn: '♘', wb: '♗', wr: '♖', wq: '♕', wk: '♔',
  bp: '♟', bn: '♞', bb: '♝', br: '♜', bq: '♛', bk: '♚'
};

const boardEl = document.getElementById('chess-mcp-board');
const statusBox = document.getElementById('statusBox');
const fenBox = document.getElementById('fenBox');
const pgnBox = document.getElementById('pgnBox');
const flipBtn = document.getElementById('flipBtn');
const resetBtn = document.getElementById('resetBtn');

const game = new Chess();
let orientation = 'white';
let selectedSquare = null;
let lastMove = null;

function getStatusText() {
  if (game.isCheckmate()) {
    return `Checkmate! ${game.turn() === 'w' ? 'Black' : 'White'} wins`;
  }
  if (game.isStalemate()) return 'Draw by stalemate';
  if (game.isThreefoldRepetition()) return 'Draw by repetition';
  if (game.isInsufficientMaterial()) return 'Draw by insufficient material';
  if (game.isDraw()) return 'Draw';
  const side = game.turn() === 'w' ? 'White' : 'Black';
  return game.inCheck() ? `${side} to move (Check)` : `${side} to move`;
}

function syncDataset() {
  boardEl.dataset.fen = game.fen();
  boardEl.dataset.turn = game.turn();
  boardEl.dataset.orientation = orientation;
  boardEl.dataset.moveCount = String(game.history().length);
  boardEl.dataset.status = game.isGameOver() ? 'game_over' : 'active';
}

function render() {
  boardEl.innerHTML = '';
  const ranks = orientation === 'white' ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
  const files = orientation === 'white' ? [...FILES] : [...FILES].reverse();

  for (const rank of ranks) {
    for (const file of files) {
      const sq = `${file}${rank}`;
      const fileIdx = FILES.indexOf(file);
      const isLight = (fileIdx + rank) % 2 === 1;

      const cell = document.createElement('div');
      cell.className = `square ${isLight ? 'light' : 'dark'}`;
      cell.dataset.square = sq;

      if (selectedSquare === sq) cell.classList.add('selected');
      if (lastMove && (lastMove.from === sq || lastMove.to === sq)) {
        cell.classList.add('last-move');
      }

      const piece = game.get(sq);
      if (piece) {
        const span = document.createElement('span');
        span.className = `piece-${piece.color}`;
        span.textContent = GLYPHS[`${piece.color}${piece.type}`];
        cell.appendChild(span);
      }

      if ((orientation === 'white' && rank === 1) || (orientation === 'black' && rank === 8)) {
        const fCoord = document.createElement('span');
        fCoord.className = 'coord coord-file';
        fCoord.textContent = file;
        cell.appendChild(fCoord);
      }
      if ((orientation === 'white' && file === 'a') || (orientation === 'black' && file === 'h')) {
        const rCoord = document.createElement('span');
        rCoord.className = 'coord coord-rank';
        rCoord.textContent = String(rank);
        cell.appendChild(rCoord);
      }

      cell.addEventListener('click', () => handleSquareClick(sq));
      boardEl.appendChild(cell);
    }
  }

  statusBox.textContent = getStatusText();
  fenBox.textContent = game.fen();
  pgnBox.textContent = game.pgn() || '(none)';
  syncDataset();
}

function tryPlayMove(from, to, promotion = 'q') {
  try {
    const move = game.move({ from, to, promotion });
    if (!move) return false;
    lastMove = { from: move.from, to: move.to };
    selectedSquare = null;
    render();
    return true;
  } catch {
    return false;
  }
}

function handleSquareClick(sq) {
  if (game.isGameOver()) return;

  if (selectedSquare) {
    if (selectedSquare === sq) {
      selectedSquare = null;
      render();
      return;
    }
    if (tryPlayMove(selectedSquare, sq)) {
      return;
    }
  }

  const piece = game.get(sq);
  if (piece && piece.color === game.turn()) {
    selectedSquare = sq;
  } else {
    selectedSquare = null;
  }
  render();
}

boardEl.addEventListener('chess-mcp:move', (event) => {
  const { from, to, promotion } = event.detail || {};
  if (from && to) {
    tryPlayMove(from, to, promotion || 'q');
  }
});

boardEl.addEventListener('chess-mcp:reset', () => {
  game.reset();
  selectedSquare = null;
  lastMove = null;
  render();
});

flipBtn.addEventListener('click', () => {
  orientation = orientation === 'white' ? 'black' : 'white';
  render();
});

resetBtn.addEventListener('click', () => {
  game.reset();
  selectedSquare = null;
  lastMove = null;
  render();
});

render();
