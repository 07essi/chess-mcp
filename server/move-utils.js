import { Chess } from 'chess.js';

const UCI_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i;

/**
 * Normalizes a partial or DOM-reconstructed FEN by inferring castling availability
 * from piece placement when castling field is '-' or missing.
 */
export function normalizeFenForValidation(fen, fenQuality = 'exact') {
  if (!fen || typeof fen !== 'string') return null;
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 4) return null;

  if (fenQuality === 'exact') {
    return parts.slice(0, 6).join(' ');
  }

  const [placement, turn = 'w', castling = '-', ep = '-', halfmove = '0', fullmove = '1'] = parts;
  let inferredCastling = castling;
  if (castling === '-') {
    const chess = new Chess();
    try {
      chess.load(`${placement} ${turn} - - 0 1`, { skipValidation: true });
      let rights = '';
      if (chess.get('e1')?.type === 'k' && chess.get('e1')?.color === 'w') {
        if (chess.get('h1')?.type === 'r' && chess.get('h1')?.color === 'w') rights += 'K';
        if (chess.get('a1')?.type === 'r' && chess.get('a1')?.color === 'w') rights += 'Q';
      }
      if (chess.get('e8')?.type === 'k' && chess.get('e8')?.color === 'b') {
        if (chess.get('h8')?.type === 'r' && chess.get('h8')?.color === 'b') rights += 'k';
        if (chess.get('a8')?.type === 'r' && chess.get('a8')?.color === 'b') rights += 'q';
      }
      inferredCastling = rights || '-';
    } catch {
      inferredCastling = '-';
    }
  }

  return `${placement} ${turn} ${inferredCastling} ${ep} ${halfmove} ${fullmove}`;
}

/**
 * Resolves SAN ("Nf3", "O-O", "e4") or UCI ("e2e4", "e7e8q") into { from, to, promotion, san, uci }
 * using chess.js against the provided board state.
 */
export function resolveMove(moveInput, boardState) {
  const raw = String(moveInput || '').trim();
  if (!raw) {
    throw new Error('Move cannot be empty. Provide SAN (e.g. "Nf3") or UCI (e.g. "e2e4").');
  }

  const normalizedFen = normalizeFenForValidation(boardState?.fen, boardState?.fenQuality);
  if (normalizedFen) {
    const chess = new Chess();
    try {
      chess.load(normalizedFen);
    } catch (err) {
      // Fall back to skipValidation if DOM FEN has unusual state
      chess.load(normalizedFen, { skipValidation: true });
    }

    // Try SAN first, then UCI
    let result = null;
    try {
      result = chess.move(raw);
    } catch {
      const uciMatch = raw.match(UCI_RE);
      if (uciMatch) {
        try {
          result = chess.move({
            from: uciMatch[1].toLowerCase(),
            to: uciMatch[2].toLowerCase(),
            promotion: uciMatch[3]?.toLowerCase()
          });
        } catch {
          result = null;
        }
      }
    }

    if (result) {
      return {
        from: result.from,
        to: result.to,
        promotion: result.promotion || null,
        san: result.san,
        uci: `${result.from}${result.to}${result.promotion || ''}`,
        resultingFen: chess.fen(),
        isCheck: chess.inCheck(),
        isCheckmate: chess.isCheckmate(),
        isGameOver: chess.isGameOver()
      };
    }

    if (boardState?.fenQuality === 'exact') {
      const legal = chess.moves().slice(0, 20).join(', ');
      throw new Error(`Illegal move "${raw}" for current position (${normalizedFen}). Legal moves include: ${legal}`);
    }
  }

  // Fallback for DOM-only boards when UCI coordinates are given explicitly
  const uciMatch = raw.match(UCI_RE);
  if (uciMatch) {
    const from = uciMatch[1].toLowerCase();
    const to = uciMatch[2].toLowerCase();
    const promotion = uciMatch[3]?.toLowerCase() || null;
    return {
      from,
      to,
      promotion,
      san: raw,
      uci: `${from}${to}${promotion || ''}`,
      resultingFen: null
    };
  }

  throw new Error(`Could not resolve move "${raw}". Either connect a board with valid FEN or provide UCI format like "e2e4".`);
}

/**
 * Computes legal moves from a FEN string.
 */
export function listLegalMoves(fen, fenQuality = 'exact') {
  const normalized = normalizeFenForValidation(fen, fenQuality);
  if (!normalized) {
    throw new Error('No valid FEN available.');
  }
  const chess = new Chess();
  chess.load(normalized, { skipValidation: fenQuality !== 'exact' });
  const verbose = chess.moves({ verbose: true });
  return {
    turn: chess.turn() === 'w' ? 'white' : 'black',
    inCheck: chess.inCheck(),
    isCheckmate: chess.isCheckmate(),
    isDraw: chess.isDraw(),
    isGameOver: chess.isGameOver(),
    moves: verbose.map((m) => ({
      san: m.san,
      uci: `${m.from}${m.to}${m.promotion || ''}`,
      from: m.from,
      to: m.to,
      promotion: m.promotion || null
    }))
  };
}
