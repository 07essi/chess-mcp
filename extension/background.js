const DEFAULT_PORT = 8765;
const BASE_RECONNECT_DELAY_MS = 3000;
const MAX_RECONNECT_DELAY_MS = 30000;
const HEARTBEAT_INTERVAL_MS = 20000;
const AUTO_PLAY_INTERVAL_MS = 1400;

let ws = null;
let currentPort = DEFAULT_PORT;
let lastError = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let heartbeatTimer = null;
let lastBoardTabId = null;
let lastSuggestion = null;

let autoPlaySide = 'off'; // 'off' | 'w' | 'b'
let autoPlayTimer = null;
let autoPlayBusy = false;
let lastAutoFen = null;
let autoPlayStatus = '';

async function loadPort() {
  try {
    const data = await chrome.storage.local.get(['mcpPort']);
    const parsed = Number(data.mcpPort);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      currentPort = parsed;
    }
  } catch {
    currentPort = DEFAULT_PORT;
  }
  return currentPort;
}

async function loadAiConfig() {
  try {
    const data = await chrome.storage.local.get(['aiConfig']);
    return data.aiConfig || { provider: 'ollama', model: 'llama3.2', baseUrl: 'http://127.0.0.1:11434', apiKey: '' };
  } catch {
    return { provider: 'ollama', model: 'llama3.2', baseUrl: 'http://127.0.0.1:11434', apiKey: '' };
  }
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
    }
  }, HEARTBEAT_INTERVAL_MS);
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = Math.min(
    BASE_RECONNECT_DELAY_MS * Math.pow(2, reconnectAttempts),
    MAX_RECONNECT_DELAY_MS
  );
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

async function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  await loadPort();
  const url = `ws://127.0.0.1:${currentPort}`;

  try {
    ws = new WebSocket(url);
  } catch (err) {
    lastError = err.message || 'Failed to construct WebSocket';
    scheduleReconnect();
    return;
  }

  ws.addEventListener('open', () => {
    lastError = null;
    reconnectAttempts = 0;
    startHeartbeat();
    ws.send(
      JSON.stringify({
        type: 'hello',
        version: chrome.runtime.getManifest().version,
        userAgent: navigator.userAgent
      })
    );
  });

  ws.addEventListener('message', (event) => {
    handleServerMessage(event.data);
  });

  ws.addEventListener('close', () => {
    stopHeartbeat();
    ws = null;
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    lastError = `Cannot reach MCP server at ${url}`;
  });
}

function disconnectWebSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  stopHeartbeat();
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
}

async function queryTabBoard(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'chess_mcp_ping' });
    if (res && res.hasBoard) {
      return res;
    }
  } catch {
    // content script not injected or tab cannot receive messages
  }
  return null;
}

async function findBoardTab() {
  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  for (const tab of activeTabs) {
    if (tab.id) {
      const info = await queryTabBoard(tab.id);
      if (info) {
        lastBoardTabId = tab.id;
        return { tab, info };
      }
    }
  }

  if (lastBoardTabId !== null) {
    try {
      const tab = await chrome.tabs.get(lastBoardTabId);
      const info = await queryTabBoard(tab.id);
      if (info) {
        return { tab, info };
      }
    } catch {
      lastBoardTabId = null;
    }
  }

  const allTabs = await chrome.tabs.query({});
  for (const tab of allTabs) {
    if (tab.id) {
      const info = await queryTabBoard(tab.id);
      if (info) {
        lastBoardTabId = tab.id;
        return { tab, info };
      }
    }
  }

  return null;
}

async function requestAiMove(aiConfig, execute = false) {
  await loadPort();
  const res = await fetch(`http://127.0.0.1:${currentPort}/api/ask-ai`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ aiConfig, execute })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `AI request failed (${res.status}). Make sure Chess MCP bridge is running.`);
  }
  return data;
}

function stopAutoPlayLoop() {
  if (autoPlayTimer) {
    clearInterval(autoPlayTimer);
    autoPlayTimer = null;
  }
  autoPlayBusy = false;
  lastAutoFen = null;
}

async function runAutoPlayTick() {
  if (autoPlaySide === 'off' || autoPlayBusy) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    autoPlayStatus = 'Waiting for bridge connection...';
    return;
  }

  autoPlayBusy = true;
  try {
    const found = await findBoardTab();
    if (!found) {
      autoPlayStatus = 'No chessboard tab found.';
      return;
    }

    const stateRes = await chrome.tabs.sendMessage(found.tab.id, {
      type: 'chess_mcp_get_board_state',
      payload: {}
    });
    if (!stateRes?.ok || !stateRes.result) {
      autoPlayStatus = stateRes?.error || 'Could not read board state.';
      return;
    }

    const state = stateRes.result;
    if (state.status === 'game_over') {
      autoPlaySide = 'off';
      stopAutoPlayLoop();
      autoPlayStatus = 'Game over — Auto-Play stopped.';
      return;
    }

    const turnChar = String(state.turn || 'w')[0].toLowerCase();
    if (turnChar !== autoPlaySide) {
      autoPlayStatus = `Waiting for ${autoPlaySide === 'w' ? 'White' : 'Black'}'s turn...`;
      return;
    }

    const placement = (state.fen || '').split(' ')[0];
    if (placement && placement === lastAutoFen) {
      return;
    }

    autoPlayStatus = `Thinking (${autoPlaySide === 'w' ? 'White' : 'Black'})...`;
    const aiConfig = await loadAiConfig();
    const data = await requestAiMove(aiConfig, true);
    lastAutoFen = placement;
    lastSuggestion = {
      ...data.suggestion,
      executed: true,
      updatedAt: new Date().toISOString()
    };
    autoPlayStatus = `Played ${data.suggestion.san} (${data.suggestion.from}→${data.suggestion.to})`;
  } catch (err) {
    autoPlayStatus = `Auto-Play error: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    autoPlayBusy = false;
  }
}

function setAutoPlaySide(side) {
  const normalized = side === 'w' || side === 'b' ? side : 'off';
  autoPlaySide = normalized;
  stopAutoPlayLoop();
  if (normalized === 'off') {
    autoPlayStatus = '';
    return;
  }
  autoPlayStatus = `Auto-Play ON (${normalized === 'w' ? 'White' : 'Black'})`;
  autoPlayTimer = setInterval(runAutoPlayTick, AUTO_PLAY_INTERVAL_MS);
  runAutoPlayTick();
}

async function handleServerMessage(rawData) {
  let msg;
  try {
    msg = JSON.parse(rawData);
  } catch {
    return;
  }

  if (!msg || !msg.id || !msg.action) return;

  const reply = (ok, resultOrError) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (ok) {
      ws.send(JSON.stringify({ id: msg.id, ok: true, result: resultOrError }));
    } else {
      ws.send(JSON.stringify({ id: msg.id, ok: false, error: String(resultOrError) }));
    }
  };

  try {
    const found = await findBoardTab();
    if (!found) {
      reply(
        false,
        'No chessboard found in any open Chrome tab. Open Chess.com, Lichess, or the practice board (http://127.0.0.1:8766).'
      );
      return;
    }

    if (msg.action === 'ping') {
      reply(true, {
        tabId: found.tab.id,
        title: found.tab.title,
        url: found.tab.url,
        adapter: found.info.adapter
      });
      return;
    }

    const response = await chrome.tabs.sendMessage(found.tab.id, {
      type: `chess_mcp_${msg.action}`,
      payload: msg.payload || {}
    });

    if (!response || !response.ok) {
      reply(false, response?.error || `Action "${msg.action}" failed on tab.`);
      return;
    }

    if (msg.action === 'suggest_move') {
      lastSuggestion = {
        ...msg.payload,
        executed: false,
        updatedAt: new Date().toISOString()
      };
    } else if (
      msg.action === 'clear_suggestion' ||
      msg.action === 'make_move' ||
      msg.action === 'reset_board'
    ) {
      lastSuggestion = null;
    }

    reply(true, {
      ...response.result,
      tab: {
        id: found.tab.id,
        title: found.tab.title,
        url: found.tab.url
      }
    });
  } catch (err) {
    reply(false, err instanceof Error ? err.message : String(err));
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'popup_get_status') {
    (async () => {
      const [found, aiConfig] = await Promise.all([findBoardTab(), loadAiConfig()]);
      sendResponse({
        wsConnected: Boolean(ws && ws.readyState === WebSocket.OPEN),
        wsState: ws ? ws.readyState : 3,
        port: currentPort,
        lastError,
        lastSuggestion,
        aiConfig,
        autoPlaySide,
        autoPlayStatus,
        boardTab: found
          ? {
              title: found.tab.title,
              url: found.tab.url,
              adapter: found.info.adapter
            }
          : null
      });
    })();
    return true;
  }

  if (message.type === 'popup_reconnect') {
    reconnectAttempts = 0;
    disconnectWebSocket();
    connectWebSocket().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'popup_set_port') {
    const nextPort = Number(message.port);
    if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
      sendResponse({ ok: false, error: 'Port must be between 1 and 65535.' });
      return false;
    }
    chrome.storage.local.set({ mcpPort: nextPort }).then(() => {
      currentPort = nextPort;
      disconnectWebSocket();
      connectWebSocket();
      sendResponse({ ok: true, port: currentPort });
    });
    return true;
  }

  if (message.type === 'popup_save_ai_config') {
    chrome.storage.local.set({ aiConfig: message.aiConfig || {} }).then(() => {
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'popup_set_autoplay') {
    (async () => {
      if (message.aiConfig) {
        await chrome.storage.local.set({ aiConfig: message.aiConfig });
      }
      setAutoPlaySide(message.side);
      sendResponse({ ok: true, autoPlaySide, autoPlayStatus });
    })();
    return true;
  }

  if (message.type === 'popup_clear_suggestion') {
    (async () => {
      lastSuggestion = null;
      const found = await findBoardTab();
      if (found) {
        await chrome.tabs.sendMessage(found.tab.id, { type: 'chess_mcp_clear_suggestion' }).catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'popup_ask_ai') {
    (async () => {
      try {
        const aiConfig = message.aiConfig || (await loadAiConfig());
        await chrome.storage.local.set({ aiConfig });
        const execute = Boolean(message.execute);
        const data = await requestAiMove(aiConfig, execute);
        lastSuggestion = {
          ...data.suggestion,
          executed: execute,
          updatedAt: new Date().toISOString()
        };
        sendResponse({ ok: true, executed: execute, suggestion: data.suggestion });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  return false;
});

chrome.alarms.create('chess-mcp-keepalive', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'chess-mcp-keepalive') {
    connectWebSocket();
  }
});

chrome.runtime.onStartup.addListener(() => {
  connectWebSocket();
});

chrome.runtime.onInstalled.addListener(() => {
  connectWebSocket();
});

connectWebSocket();
