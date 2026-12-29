(() => {
  const FILES = 'abcdefgh';
  const PIECE_LETTERS = {
    king: 'k',
    queen: 'q',
    rook: 'r',
    bishop: 'b',
    knight: 'n',
    pawn: 'p'
  };
  const OVERLAY_ID = 'chess-mcp-suggestion-overlay';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let activeSuggestion = null;
  let fenWatchTimer = null;
  let layoutListenersAttached = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function gridToFenPlacement(grid) {
    return grid
      .map((row) => {
        let out = '';
        let empty = 0;
        for (const cell of row) {
          if (!cell) {
            empty += 1;
          } else {
            if (empty > 0) {
              out += String(empty);
              empty = 0;
            }
            out += cell;
          }
        }
        if (empty > 0) out += String(empty);
        return out;
      })
      .join('/');
  }

  function squareToVisualCoords(square, orientation) {
    const fileIdx = FILES.indexOf(square[0].toLowerCase());
    const rankIdx = Number(square[1]) - 1;
    if (fileIdx < 0 || rankIdx < 0 || rankIdx > 7) {
      throw new Error(`Invalid square "${square}".`);
    }
    if (orientation === 'black') {
      return { vx: 7 - fileIdx, vy: rankIdx };
    }
    return { vx: fileIdx, vy: 7 - rankIdx };
  }

  function getSquareCenter(boardEl, square, orientation) {
    const rect = boardEl.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      throw new Error('Chessboard element is not visible on screen.');
    }
    const { vx, vy } = squareToVisualCoords(square, orientation);
    const sqW = rect.width / 8;
    const sqH = rect.height / 8;
    return {
      clientX: rect.left + (vx + 0.5) * sqW,
      clientY: rect.top + (vy + 0.5) * sqH
    };
  }

  function dispatchClickAt(targetEl, clientX, clientY) {
    const common = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
      buttons: 1
    };

    targetEl.dispatchEvent(
      new PointerEvent('pointerdown', {
        ...common,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true
      })
    );
    targetEl.dispatchEvent(new MouseEvent('mousedown', common));

    const upOpts = { ...common, buttons: 0 };
    targetEl.dispatchEvent(
      new PointerEvent('pointerup', {
        ...upOpts,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true
      })
    );
    targetEl.dispatchEvent(new MouseEvent('mouseup', upOpts));
    targetEl.dispatchEvent(new MouseEvent('click', upOpts));
  }

  function clearSuggestionOverlay() {
    activeSuggestion = null;
    if (fenWatchTimer) {
      clearInterval(fenWatchTimer);
      fenWatchTimer = null;
    }
    const existing = document.getElementById(OVERLAY_ID);
    if (existing) existing.remove();
    return { cleared: true };
  }

  function positionOverlayToBoard(overlay, boardEl) {
    const rect = boardEl.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) {
      overlay.style.display = 'none';
      return false;
    }
    overlay.style.display = 'block';
    overlay.style.left = `${rect.left}px`;
    overlay.style.top = `${rect.top}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    return true;
  }

  function renderSuggestionOverlay(detected, payload) {
    clearSuggestionOverlay();

    const { adapter, el: boardEl } = detected;
    const { from, to, san, uci, reason, evaluation } = payload || {};
    if (!from || !to) {
      throw new Error('Suggestion requires "from" and "to" squares.');
    }

    const beforeState = adapter.getState(boardEl);
    const orientation = beforeState.orientation || 'white';
    const fromCoords = squareToVisualCoords(from, orientation);
    const toCoords = squareToVisualCoords(to, orientation);

    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('data-from', from);
    overlay.setAttribute('data-to', to);
    overlay.setAttribute('data-san', san || `${from}${to}`);
    overlay.style.position = 'fixed';
    overlay.style.pointerEvents = 'none';
    overlay.style.zIndex = '2147483646';
    overlay.style.overflow = 'visible';

    positionOverlayToBoard(overlay, boardEl);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 800 800');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.style.display = 'block';
    svg.style.overflow = 'visible';

    const defs = document.createElementNS(SVG_NS, 'defs');
    const marker = document.createElementNS(SVG_NS, 'marker');
    marker.setAttribute('id', 'chess-mcp-arrowhead');
    marker.setAttribute('markerWidth', '4.5');
    marker.setAttribute('markerHeight', '4.5');
    marker.setAttribute('refX', '2.4');
    marker.setAttribute('refY', '2.25');
    marker.setAttribute('orient', 'auto');
    const arrowPath = document.createElementNS(SVG_NS, 'path');
    arrowPath.setAttribute('d', 'M0,0.4 L3.8,2.25 L0,4.1 Z');
    arrowPath.setAttribute('fill', 'rgba(34, 197, 94, 0.92)');
    marker.appendChild(arrowPath);
    defs.appendChild(marker);
    svg.appendChild(defs);

    const fromRect = document.createElementNS(SVG_NS, 'rect');
    fromRect.setAttribute('x', String(fromCoords.vx * 100));
    fromRect.setAttribute('y', String(fromCoords.vy * 100));
    fromRect.setAttribute('width', '100');
    fromRect.setAttribute('height', '100');
    fromRect.setAttribute('fill', 'rgba(245, 158, 11, 0.32)');
    svg.appendChild(fromRect);

    const toRect = document.createElementNS(SVG_NS, 'rect');
    toRect.setAttribute('x', String(toCoords.vx * 100));
    toRect.setAttribute('y', String(toCoords.vy * 100));
    toRect.setAttribute('width', '100');
    toRect.setAttribute('height', '100');
    toRect.setAttribute('fill', 'rgba(34, 197, 94, 0.36)');
    svg.appendChild(toRect);

    const x1 = fromCoords.vx * 100 + 50;
    const y1 = fromCoords.vy * 100 + 50;
    const x2 = toCoords.vx * 100 + 50;
    const y2 = toCoords.vy * 100 + 50;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const startTrim = 12;
    const endTrim = 24;

    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', String(x1 + (dx / len) * startTrim));
    line.setAttribute('y1', String(y1 + (dy / len) * startTrim));
    line.setAttribute('x2', String(x2 - (dx / len) * endTrim));
    line.setAttribute('y2', String(y2 - (dy / len) * endTrim));
    line.setAttribute('stroke', 'rgba(34, 197, 94, 0.92)');
    line.setAttribute('stroke-width', '18');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('marker-end', 'url(#chess-mcp-arrowhead)');
    svg.appendChild(line);

    overlay.appendChild(svg);

    const pill = document.createElement('div');
    pill.style.position = 'absolute';
    pill.style.top = '8px';
    pill.style.left = '8px';
    pill.style.maxWidth = 'calc(100% - 16px)';
    pill.style.padding = '5px 9px';
    pill.style.borderRadius = '8px';
    pill.style.background = 'rgba(15, 23, 42, 0.92)';
    pill.style.border = '1px solid rgba(34, 197, 94, 0.65)';
    pill.style.color = '#f8fafc';
    pill.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    pill.style.fontSize = '12px';
    pill.style.fontWeight = '600';
    pill.style.boxShadow = '0 4px 14px rgba(0, 0, 0, 0.4)';
    pill.style.whiteSpace = 'nowrap';
    pill.style.overflow = 'hidden';
    pill.style.textOverflow = 'ellipsis';

    const labelParts = [`AI: ${san || uci} (${from}→${to})`];
    if (evaluation) labelParts.push(`[${evaluation}]`);
    if (reason) labelParts.push(`— ${reason}`);
    pill.textContent = labelParts.join(' ');
    overlay.appendChild(pill);

    (document.body || document.documentElement).appendChild(overlay);

    activeSuggestion = {
      boardEl,
      adapter,
      initialPlacement: (beforeState.fen || '').split(' ')[0],
      payload
    };

    if (!layoutListenersAttached) {
      layoutListenersAttached = true;
      const syncOverlay = () => {
        const el = document.getElementById(OVERLAY_ID);
        if (el && activeSuggestion?.boardEl) {
          positionOverlayToBoard(el, activeSuggestion.boardEl);
        }
      };
      window.addEventListener('resize', syncOverlay, { passive: true });
      window.addEventListener('scroll', syncOverlay, { passive: true, capture: true });
    }

    // Automatically clear the suggestion once a move is played on the board
    fenWatchTimer = setInterval(() => {
      if (!activeSuggestion) return;
      try {
        const current = activeSuggestion.adapter.getState(activeSuggestion.boardEl);
        const currentPlacement = (current.fen || '').split(' ')[0];
        if (currentPlacement && currentPlacement !== activeSuggestion.initialPlacement) {
          clearSuggestionOverlay();
        }
      } catch {
        clearSuggestionOverlay();
      }
    }, 500);

    return {
      suggested: true,
      from,
      to,
      san: san || `${from}${to}`,
      uci: uci || `${from}${to}`,
      orientation
    };
  }

  // Adapter 1: Built-in local practice board (demo/index.html)
  const practiceAdapter = {
    name: 'practice',
    detect() {
      return document.querySelector('#chess-mcp-board[data-chess-mcp-board="true"]');
    },
    getState(boardEl) {
      return {
        adapter: this.name,
        fen: boardEl.dataset.fen || '',
        fenQuality: 'exact',
        turn: boardEl.dataset.turn || 'w',
        orientation: boardEl.dataset.orientation || 'white',
        status: boardEl.dataset.status || 'active',
        moveCount: Number(boardEl.dataset.moveCount || 0)
      };
    },
    async makeMove(boardEl, { from, to, promotion }) {
      clearSuggestionOverlay();
      const beforeFen = boardEl.dataset.fen;
      boardEl.dispatchEvent(
        new CustomEvent('chess-mcp:move', {
          bubbles: true,
          detail: { from, to, promotion: promotion || undefined }
        })
      );
      await sleep(50);
      const afterState = this.getState(boardEl);
      if (afterState.fen === beforeFen) {
        throw new Error(`Move ${from}${to} was not applied by practice board.`);
      }
      return afterState;
    },
    async reset(boardEl) {
      clearSuggestionOverlay();
      boardEl.dispatchEvent(new CustomEvent('chess-mcp:reset', { bubbles: true }));
      await sleep(50);
      return this.getState(boardEl);
    }
  };

  // Adapter 2: Lichess (analysis / bot / study boards using chessground)
  const lichessAdapter = {
    name: 'lichess',
    detect() {
      return document.querySelector('.cg-wrap cg-board') || document.querySelector('cg-board');
    },
    getOrientation(boardEl) {
      const wrap = boardEl.closest('.cg-wrap');
      return wrap && wrap.classList.contains('orientation-black') ? 'black' : 'white';
    },
    inferTurn() {
      const plies = document.querySelectorAll('l4x kwdb, .tview2 move, rm6 l4x kwdb').length;
      if (plies > 0) {
        return plies % 2 === 0 ? 'w' : 'b';
      }
      const bottomRunning = document.querySelector('.rclock-bottom.running');
      if (bottomRunning) {
        const wrap = document.querySelector('.cg-wrap');
        return wrap && wrap.classList.contains('orientation-black') ? 'b' : 'w';
      }
      return 'w';
    },
    getState(boardEl) {
      const rect = boardEl.getBoundingClientRect();
      const sqW = rect.width / 8;
      const sqH = rect.height / 8;
      const orientation = this.getOrientation(boardEl);
      const grid = Array.from({ length: 8 }, () => Array(8).fill(null));

      const pieces = boardEl.querySelectorAll('piece');
      for (const piece of pieces) {
        const classes = piece.classList;
        if (classes.contains('ghost')) continue;

        const color = classes.contains('white') ? 'w' : classes.contains('black') ? 'b' : null;
        let role = null;
        for (const [name, letter] of Object.entries(PIECE_LETTERS)) {
          if (classes.contains(name)) {
            role = letter;
            break;
          }
        }
        if (!color || !role) continue;

        const style = piece.getAttribute('style') || '';
        const match = style.match(/translate(?:3d)?\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px/);
        if (!match || !sqW || !sqH) continue;

        const vx = Math.round(Number(match[1]) / sqW);
        const vy = Math.round(Number(match[2]) / sqH);
        if (vx < 0 || vx > 7 || vy < 0 || vy > 7) continue;

        const fileIdx = orientation === 'black' ? 7 - vx : vx;
        const rankIdx = orientation === 'black' ? vy : 7 - vy;
        const fenRow = 7 - rankIdx;
        grid[fenRow][fileIdx] = color === 'w' ? role.toUpperCase() : role;
      }

      const turn = this.inferTurn();
      const placement = gridToFenPlacement(grid);
      return {
        adapter: this.name,
        fen: `${placement} ${turn} - - 0 1`,
        fenQuality: 'dom',
        turn,
        orientation
      };
    },
    async makeMove(boardEl, { from, to, promotion }) {
      clearSuggestionOverlay();
      const orientation = this.getOrientation(boardEl);
      const fromPt = getSquareCenter(boardEl, from, orientation);
      const toPt = getSquareCenter(boardEl, to, orientation);

      const getPointEl = (pt) =>
        (boardEl.shadowRoot &&
          typeof boardEl.shadowRoot.elementFromPoint === 'function' &&
          boardEl.shadowRoot.elementFromPoint(pt.clientX, pt.clientY)) ||
        document.elementFromPoint(pt.clientX, pt.clientY) ||
        boardEl;

      const fromTarget = getPointEl(fromPt);
      dispatchClickAt(fromTarget, fromPt.clientX, fromPt.clientY);
      await sleep(60);

      const toTarget = getPointEl(toPt);
      dispatchClickAt(toTarget, toPt.clientX, toPt.clientY);
      await sleep(100);

      const promoChoice = document.querySelector('#promotion-choice');
      if (promoChoice) {
        const promoRole =
          Object.keys(PIECE_LETTERS).find((k) => PIECE_LETTERS[k] === (promotion || 'q')) || 'queen';
        const promoPiece = promoChoice.querySelector(`piece.${promoRole}`);
        if (promoPiece) {
          promoPiece.click();
          await sleep(80);
        }
      }

      return this.getState(boardEl);
    }
  };

  // Adapter 3: Chess.com (analysis / bot / puzzles / board using wc-chess-board)
  const chessComAdapter = {
    name: 'chesscom',
    detect() {
      return document.querySelector('wc-chess-board') || document.querySelector('chess-board');
    },
    getOrientation(boardEl) {
      return boardEl.classList.contains('flipped') ? 'black' : 'white';
    },
    inferTurn(boardEl) {
      const selectedPlyEl = document.querySelector(
        'wc-simple-move-list [data-ply].selected, wc-move-list [data-ply].selected, .move-list-wrapper [data-ply].selected, .node.selected[data-ply]'
      );
      if (selectedPlyEl) {
        const ply = Number(selectedPlyEl.getAttribute('data-ply'));
        if (Number.isInteger(ply) && ply > 0) {
          return ply % 2 === 0 ? 'w' : 'b';
        }
      }

      const plyNodes = document.querySelectorAll(
        'wc-simple-move-list .node, wc-move-list .node, .move-list-wrapper .node, wc-simple-move-list [data-ply], wc-move-list [data-ply]'
      );
      if (plyNodes.length > 0) {
        return plyNodes.length % 2 === 0 ? 'w' : 'b';
      }

      const orientation = this.getOrientation(boardEl);
      if (document.querySelector('.clock-bottom.clock-player-turn')) {
        return orientation === 'black' ? 'b' : 'w';
      }
      if (document.querySelector('.clock-top.clock-player-turn')) {
        return orientation === 'black' ? 'w' : 'b';
      }

      return 'w';
    },
    getState(boardEl) {
      const orientation = this.getOrientation(boardEl);
      const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
      const root = boardEl.shadowRoot || boardEl;
      const pieces = root.querySelectorAll('.piece');

      for (const piece of pieces) {
        let code = null;
        let sqClass = null;
        for (const cls of piece.classList) {
          if (/^[wb][kqrbnp]$/.test(cls)) code = cls;
          if (/^square-[1-8][1-8]$/.test(cls)) sqClass = cls;
        }
        if (!code || !sqClass) continue;

        const fileIdx = Number(sqClass[7]) - 1;
        const rankIdx = Number(sqClass[8]) - 1;
        const fenRow = 7 - rankIdx;
        const letter = code[0] === 'w' ? code[1].toUpperCase() : code[1];
        grid[fenRow][fileIdx] = letter;
      }

      const turn = this.inferTurn(boardEl);
      const placement = gridToFenPlacement(grid);
      return {
        adapter: this.name,
        fen: `${placement} ${turn} - - 0 1`,
        fenQuality: 'dom',
        turn,
        orientation
      };
    },
    async makeMove(boardEl, { from, to, promotion }) {
      clearSuggestionOverlay();
      const orientation = this.getOrientation(boardEl);
      const fromPt = getSquareCenter(boardEl, from, orientation);
      const toPt = getSquareCenter(boardEl, to, orientation);

      const getPointEl = (pt) =>
        (boardEl.shadowRoot &&
          typeof boardEl.shadowRoot.elementFromPoint === 'function' &&
          boardEl.shadowRoot.elementFromPoint(pt.clientX, pt.clientY)) ||
        document.elementFromPoint(pt.clientX, pt.clientY) ||
        boardEl;

      const fromTarget = getPointEl(fromPt);
      dispatchClickAt(fromTarget, fromPt.clientX, fromPt.clientY);
      await sleep(60);

      const toTarget = getPointEl(toPt);
      dispatchClickAt(toTarget, toPt.clientX, toPt.clientY);
      await sleep(100);

      const promoWindow = document.querySelector('.promotion-window');
      if (promoWindow) {
        const promoChar = promotion || 'q';
        const promoBtn =
          promoWindow.querySelector(`.promotion-piece.w${promoChar}`) ||
          promoWindow.querySelector(`.promotion-piece.b${promoChar}`);
        if (promoBtn) {
          promoBtn.click();
          await sleep(80);
        }
      }

      return this.getState(boardEl);
    }
  };

  const ADAPTERS = [practiceAdapter, lichessAdapter, chessComAdapter];

  function detectActiveAdapter() {
    for (const adapter of ADAPTERS) {
      const el = adapter.detect();
      if (el) {
        return { adapter, el };
      }
    }
    return null;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'chess_mcp_ping') {
      const detected = detectActiveAdapter();
      sendResponse(
        detected
          ? { hasBoard: true, adapter: detected.adapter.name }
          : { hasBoard: false, adapter: null }
      );
      return false;
    }

    if (message.type === 'chess_mcp_clear_suggestion') {
      sendResponse({ ok: true, result: clearSuggestionOverlay() });
      return false;
    }

    const detected = detectActiveAdapter();
    if (!detected) {
      sendResponse({ ok: false, error: 'No chessboard detected on this page.' });
      return false;
    }

    if (message.type === 'chess_mcp_get_board_state') {
      try {
        const result = detected.adapter.getState(detected.el);
        sendResponse({ ok: true, result });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || String(err) });
      }
      return false;
    }

    if (message.type === 'chess_mcp_suggest_move') {
      try {
        const result = renderSuggestionOverlay(detected, message.payload || {});
        sendResponse({ ok: true, result });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || String(err) });
      }
      return false;
    }

    if (message.type === 'chess_mcp_make_move') {
      (async () => {
        try {
          const result = await detected.adapter.makeMove(detected.el, message.payload || {});
          sendResponse({ ok: true, result });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'chess_mcp_reset_board') {
      (async () => {
        try {
          if (!detected.adapter.reset) {
            throw new Error(`Reset is not supported for "${detected.adapter.name}" boards.`);
          }
          const result = await detected.adapter.reset(detected.el);
          sendResponse({ ok: true, result });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || String(err) });
        }
      })();
      return true;
    }

    return false;
  });
})();
