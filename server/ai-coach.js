import { listLegalMoves, resolveMove } from './move-utils.js';

const DEFAULT_URLS = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  ollama: 'http://127.0.0.1:11434',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com/v1'
};

function buildPrompt(boardState, legalInfo) {
  const legalList = legalInfo.moves.map((m) => m.san).join(', ');
  return [
    `You are a strong chess coach analyzing a position.`,
    `Position FEN: ${boardState.fen}`,
    `Turn: ${legalInfo.turn}${legalInfo.inCheck ? ' (in check)' : ''}`,
    `Legal moves (SAN): ${legalList}`,
    ``,
    `Pick the strongest move from the legal moves list above.`,
    `Respond ONLY with valid JSON in this exact shape:`,
    `{"move":"<SAN from legal moves>","evaluation":"<short eval like +0.5 or Equal>","reason":"<concise 1-sentence reason>"}`
  ].join('\n');
}

function parseAiResponse(rawText, boardState, legalInfo) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error('AI returned an empty response.');
  }

  let moveCandidate = null;
  let reason = '';
  let evaluation = '';

  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.move) moveCandidate = String(parsed.move).trim();
      if (parsed.reason) reason = String(parsed.reason).trim();
      if (parsed.evaluation) evaluation = String(parsed.evaluation).trim();
    } catch {
      // Fall back to token extraction below
    }
  }

  if (moveCandidate) {
    try {
      const resolved = resolveMove(moveCandidate, boardState);
      return { resolved, reason, evaluation, raw: trimmed };
    } catch {
      moveCandidate = null;
    }
  }

  // Fallback: match any legal SAN or UCI token mentioned in the text
  const legalByLength = [...legalInfo.moves].sort((a, b) => b.san.length - a.san.length);
  for (const m of legalByLength) {
    const escapedSan = m.san.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^A-Za-z0-9])${escapedSan}(?:$|[^A-Za-z0-9])`);
    if (re.test(trimmed)) {
      const resolved = resolveMove(m.san, boardState);
      return { resolved, reason: trimmed.slice(0, 140), evaluation, raw: trimmed };
    }
  }

  for (const m of legalInfo.moves) {
    if (trimmed.toLowerCase().includes(m.uci)) {
      const resolved = resolveMove(m.uci, boardState);
      return { resolved, reason: trimmed.slice(0, 140), evaluation, raw: trimmed };
    }
  }

  throw new Error(`Could not find a legal chess move in AI response: "${trimmed.slice(0, 160)}"`);
}

async function callProvider(config, prompt) {
  const provider = (config.provider || 'ollama').toLowerCase();
  const baseUrl = (config.baseUrl || DEFAULT_URLS[provider] || '').replace(/\/+$/, '');
  const apiKey = (config.apiKey || '').trim();
  const model = (config.model || '').trim();

  if (!model) {
    throw new Error('Model name is required (e.g. "llama3.2", "gpt-4o-mini", "gemini-2.5-flash").');
  }

  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Gemini API key is required.');
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `Gemini API error (${res.status})`);
    }
    return data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  }

  if (provider === 'anthropic') {
    if (!apiKey) throw new Error('Anthropic API key is required.');
    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
    }
    return data?.content?.map((c) => c.text || '').join('') || '';
  }

  if (provider === 'ollama' && !baseUrl.endsWith('/v1')) {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0.2 },
        messages: [{ role: 'user', content: prompt }]
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Ollama error (${res.status}). Is Ollama running?`);
    }
    return data?.message?.content || '';
  }

  // OpenAI-compatible (/chat/completions): openai, openrouter, groq, custom, or ollama /v1
  if (!baseUrl) {
    throw new Error('Base URL is required for custom OpenAI-compatible provider.');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider === 'openrouter' || baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'http://127.0.0.1:8765';
    headers['X-Title'] = 'Chess MCP Bridge';
  }

  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 2048,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `AI API error (${res.status})`);
  }
  const choiceMsg = data?.choices?.[0]?.message;
  return choiceMsg?.content || choiceMsg?.reasoning_content || choiceMsg?.reasoning || '';
}

/**
 * Queries a configured AI provider for the best move given a boardState,
 * validates it against chess.js legal moves, and returns the resolved suggestion.
 */
export async function askAiForMove(boardState, aiConfig) {
  if (!boardState?.fen) {
    throw new Error('Board FEN is unavailable.');
  }
  const legalInfo = listLegalMoves(boardState.fen, boardState.fenQuality || 'exact');
  if (legalInfo.isGameOver || legalInfo.moves.length === 0) {
    throw new Error('Game is already over — no legal moves available.');
  }

  const prompt = buildPrompt(boardState, legalInfo);
  const rawText = await callProvider(aiConfig, prompt);
  const parsed = parseAiResponse(rawText, boardState, legalInfo);

  return {
    from: parsed.resolved.from,
    to: parsed.resolved.to,
    promotion: parsed.resolved.promotion,
    san: parsed.resolved.san,
    uci: parsed.resolved.uci,
    reason: parsed.reason || null,
    evaluation: parsed.evaluation || null,
    provider: aiConfig.provider || 'custom',
    model: aiConfig.model
  };
}
