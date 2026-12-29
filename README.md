# Chess MCP Bridge

An MCP (Model Context Protocol) server + Chrome/Brave MV3 extension that lets **any AI** (Antigravity, Claude Desktop, Cursor, VS Code, OpenCode, Ollama, Gemini, OpenAI, OpenRouter, etc.) read a chessboard in your browser (**Chess.com**, **Lichess**, or the built-in practice board), **suggest moves with an arrow overlay**, or execute moves when asked.

## Structure

- `server/mcp-server.js` — Dual-mode MCP server (`stdio` + Streamable HTTP `/mcp`) and local WebSocket bridge (`ws://127.0.0.1:8765`). Automatically shares port `8765` across multiple AI clients without `EADDRINUSE`.
- `server/ai-coach.js` — Universal AI coach connector supporting Ollama, Google Gemini, OpenAI, OpenRouter, Groq, Anthropic Claude, and any OpenAI-compatible endpoint.
- `server/move-utils.js` — SAN/UCI move resolution and legal move validation via `chess.js`.
- `extension/` — Chrome/Brave MV3 extension (`manifest.json`, `background.js`, `content.js`, `popup.*`) with on-board SVG arrow overlays and Direct AI Coach popup.
- `demo/` — Built-in local practice chessboard (`http://127.0.0.1:8766`).
- `scripts/test-cli.js` — Interactive terminal MCP client (`npm run test-cli`).
- `test/mcp.test.js` & `test/adapters.test.js` — Unit, JSDOM adapter/overlay, Streamable HTTP, and multi-client end-to-end tests.

## Exposed MCP Tools

- `get_connection_status` — Checks if the browser extension is connected and detects the active chessboard tab.
- `get_board_state` — Reads current FEN, turn, orientation, adapter name, and legal moves.
- `get_legal_moves` — Lists all legal moves in SAN & UCI notation.
- `suggest_move` — Validates a move and draws a green arrow + square highlights + reason badge directly on the chessboard (Chess.com, Lichess, or Practice) without auto-clicking.
- `clear_suggestion` — Clears the current suggestion arrow from the board and popup.
- `make_move` — Executes a move on the board (accepts SAN like `"Nf3"`, `"O-O"` or UCI like `"e2e4"`, `"e7e8q"`).
- `reset_board` — Resets the built-in practice board to the starting position.

## Setup

### 1. Load / Reload the Extension in Brave or Chrome
1. Open `brave://extensions` (or `chrome://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** (or **Reload ↻** if already loaded) and select:
   `/home/sanchit/chess-mcp/extension`

### 2. Connect Any AI

#### Option A: Any MCP Client (Stdio — Antigravity, Claude Desktop, Cursor, OpenCode, etc.)
```json
{
  "mcpServers": {
    "chess": {
      "command": "node",
      "args": ["/home/sanchit/chess-mcp/server/mcp-server.js"]
    }
  }
}
```

#### Option B: Any Streamable HTTP MCP Client
Start the persistent bridge:
```bash
cd /home/sanchit/chess-mcp
npm run bridge
```
Then point your MCP client to:
```json
{
  "mcpServers": {
    "chess": {
      "url": "http://127.0.0.1:8765/mcp"
    }
  }
}
```

#### Option C: Direct AI Coach in Extension Popup (Ollama / Gemini / OpenAI / OpenRouter / Groq / Claude)
1. Start the bridge (`npm run bridge`).
2. Open the extension popup, click **Settings** under **Direct AI Coach**, choose your provider/model/API key, and click **Save AI Config**.
3. Open Chess.com (analysis/bot/puzzle), Lichess, or `http://127.0.0.1:8766` and click **Suggest Best Move (AI)** to draw the move arrow directly on the board.

> **Note:** On Chess.com / Lichess, use move suggestions and automation only for analysis, puzzles, bot games, or study — using live move assistance during rated multiplayer matches violates site Fair Play rules.
