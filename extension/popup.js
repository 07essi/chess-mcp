const wsBadge = document.getElementById('wsBadge');
const wsText = document.getElementById('wsText');
const boardText = document.getElementById('boardText');
const errorText = document.getElementById('errorText');
const portInput = document.getElementById('portInput');
const savePortBtn = document.getElementById('savePortBtn');
const reconnectBtn = document.getElementById('reconnectBtn');
const copyMcpBtn = document.getElementById('copyMcpBtn');
const openDemoBtn = document.getElementById('openDemoBtn');

const suggestionBody = document.getElementById('suggestionBody');
const clearSuggestionBtn = document.getElementById('clearSuggestionBtn');
const askAiBtn = document.getElementById('askAiBtn');
const playAiBtn = document.getElementById('playAiBtn');
const autoPlaySelect = document.getElementById('autoPlaySelect');
const autoPlayText = document.getElementById('autoPlayText');
const toggleAiSettingsBtn = document.getElementById('toggleAiSettingsBtn');
const aiSettingsBox = document.getElementById('aiSettingsBox');
const aiProvider = document.getElementById('aiProvider');
const aiModel = document.getElementById('aiModel');
const aiBaseUrl = document.getElementById('aiBaseUrl');
const aiApiKey = document.getElementById('aiApiKey');
const saveAiBtn = document.getElementById('saveAiBtn');
const aiStatusText = document.getElementById('aiStatusText');

const PROVIDER_DEFAULTS = {
  ollama: { baseUrl: 'http://127.0.0.1:11434', model: 'llama3.2' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-latest' },
  custom: { baseUrl: '', model: '' }
};

let portInitialized = false;
let aiInitialized = false;

function renderSuggestion(suggestion) {
  if (!suggestion || !suggestion.from || !suggestion.to) {
    suggestionBody.className = 'suggestion-empty';
    suggestionBody.innerHTML =
      'No suggestion yet. Ask your MCP AI or click <strong>Suggest Move</strong> / <strong>Play Move</strong> below.';
    clearSuggestionBtn.hidden = true;
    return;
  }

  suggestionBody.className = '';
  suggestionBody.innerHTML = '';

  const moveLine = document.createElement('div');
  moveLine.className = 'suggestion-move';
  const evalPart = suggestion.evaluation ? ` [${suggestion.evaluation}]` : '';
  moveLine.textContent = `${suggestion.san || suggestion.uci} (${suggestion.from} → ${suggestion.to})${evalPart}`;
  suggestionBody.appendChild(moveLine);

  if (suggestion.reason) {
    const reasonLine = document.createElement('div');
    reasonLine.className = 'suggestion-reason';
    reasonLine.textContent = suggestion.reason;
    suggestionBody.appendChild(reasonLine);
  }

  clearSuggestionBtn.hidden = false;
}

function getCurrentAiConfig() {
  return {
    provider: aiProvider.value,
    model: aiModel.value.trim(),
    baseUrl: aiBaseUrl.value.trim(),
    apiKey: aiApiKey.value
  };
}

async function refreshStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'popup_get_status' });
    if (!res) return;

    wsBadge.textContent = res.wsConnected ? 'Connected' : 'Disconnected';
    wsBadge.className = `badge ${res.wsConnected ? 'badge-on' : 'badge-off'}`;
    wsText.textContent = `ws://127.0.0.1:${res.port}`;

    if (!portInitialized) {
      portInput.value = String(res.port);
      portInitialized = true;
    }

    if (!aiInitialized && res.aiConfig) {
      aiProvider.value = res.aiConfig.provider || 'ollama';
      aiModel.value = res.aiConfig.model || '';
      aiBaseUrl.value = res.aiConfig.baseUrl || '';
      aiApiKey.value = res.aiConfig.apiKey || '';
      aiInitialized = true;
    }

    if (res.boardTab) {
      boardText.textContent = `${res.boardTab.adapter} (${res.boardTab.title || 'Tab'})`;
    } else {
      boardText.textContent = 'None detected';
    }

    renderSuggestion(res.lastSuggestion);

    if (res.autoPlaySide) {
      autoPlaySelect.value = res.autoPlaySide;
    }
    if (res.autoPlayStatus) {
      autoPlayText.textContent = res.autoPlayStatus;
      autoPlayText.hidden = false;
    } else {
      autoPlayText.hidden = true;
    }

    if (!res.wsConnected && res.lastError) {
      errorText.textContent = res.lastError;
      errorText.hidden = false;
    } else {
      errorText.hidden = true;
    }
  } catch (err) {
    errorText.textContent = err.message || 'Unable to query background worker.';
    errorText.hidden = false;
  }
}

aiProvider.addEventListener('change', () => {
  const preset = PROVIDER_DEFAULTS[aiProvider.value];
  if (preset) {
    if (preset.baseUrl) aiBaseUrl.value = preset.baseUrl;
    if (preset.model) aiModel.value = preset.model;
  }
});

toggleAiSettingsBtn.addEventListener('click', () => {
  aiSettingsBox.hidden = !aiSettingsBox.hidden;
});

saveAiBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'popup_save_ai_config',
    aiConfig: getCurrentAiConfig()
  });
  aiStatusText.textContent = 'AI config saved.';
  aiStatusText.hidden = false;
  setTimeout(() => {
    aiStatusText.hidden = true;
  }, 2000);
});

async function runAiAction(execute) {
  askAiBtn.disabled = true;
  playAiBtn.disabled = true;
  const activeBtn = execute ? playAiBtn : askAiBtn;
  const originalLabel = activeBtn.textContent;
  activeBtn.textContent = execute ? 'Playing...' : 'Thinking...';
  aiStatusText.hidden = true;

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'popup_ask_ai',
      aiConfig: getCurrentAiConfig(),
      execute
    });
    if (!res?.ok) {
      aiStatusText.textContent = res?.error || 'Failed to get AI response.';
      aiStatusText.hidden = false;
    } else {
      renderSuggestion(res.suggestion);
      aiStatusText.textContent = execute
        ? `Played ${res.suggestion.san} (${res.suggestion.from}→${res.suggestion.to})`
        : `Arrow drawn on board (${res.suggestion.san})`;
      aiStatusText.hidden = false;
    }
  } catch (err) {
    aiStatusText.textContent = err.message || 'Failed to ask AI.';
    aiStatusText.hidden = false;
  } finally {
    askAiBtn.disabled = false;
    playAiBtn.disabled = false;
    activeBtn.textContent = originalLabel;
  }
}

askAiBtn.addEventListener('click', () => runAiAction(false));
playAiBtn.addEventListener('click', () => runAiAction(true));

autoPlaySelect.addEventListener('change', async () => {
  const res = await chrome.runtime.sendMessage({
    type: 'popup_set_autoplay',
    side: autoPlaySelect.value,
    aiConfig: getCurrentAiConfig()
  });
  if (res?.autoPlayStatus) {
    autoPlayText.textContent = res.autoPlayStatus;
    autoPlayText.hidden = false;
  } else {
    autoPlayText.hidden = true;
  }
});

clearSuggestionBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'popup_clear_suggestion' });
  renderSuggestion(null);
});

savePortBtn.addEventListener('click', async () => {
  const port = Number(portInput.value);
  const res = await chrome.runtime.sendMessage({ type: 'popup_set_port', port });
  if (!res?.ok) {
    errorText.textContent = res?.error || 'Invalid port';
    errorText.hidden = false;
    return;
  }
  await refreshStatus();
});

reconnectBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'popup_reconnect' });
  setTimeout(refreshStatus, 400);
});

copyMcpBtn.addEventListener('click', async () => {
  const port = Number(portInput.value) || 8765;
  const snippet = JSON.stringify(
    {
      mcpServers: {
        chess: {
          command: 'node',
          args: ['/home/sanchit/chess-mcp/server/mcp-server.js']
        },
        'chess-http': {
          url: `http://127.0.0.1:${port}/mcp`
        }
      }
    },
    null,
    2
  );
  try {
    await navigator.clipboard.writeText(snippet);
    aiStatusText.textContent = 'MCP JSON config copied to clipboard.';
    aiStatusText.hidden = false;
    setTimeout(() => {
      aiStatusText.hidden = true;
    }, 2500);
  } catch {
    aiStatusText.textContent = `MCP HTTP URL: http://127.0.0.1:${port}/mcp`;
    aiStatusText.hidden = false;
  }
});

openDemoBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'http://127.0.0.1:8766/' });
});

refreshStatus();
setInterval(refreshStatus, 1500);
