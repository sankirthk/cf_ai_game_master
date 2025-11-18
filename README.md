# Board Game Night Studio

A Cloudflare-native conversational agent that assists with planning and hosting board-game nights. The project demonstrates how to build a stateful AI application using Cloudflare Agents, Workers AI, state synchronization, and optional Browser Rendering for live web-integrated tools.

## Overview

Board Game Night Studio provides a compact, end-to-end example of an AI-powered application Agen built on the Cloudflare platform. It handles game recommendations, rules explanations, event planning, and invitation text generation while maintaining durable, personalized memory over time.

Key capabilities include:

- Four internally managed functional modes (recommendations, rules, planning, invites) selected automatically by the model
- Persistent memory for game libraries, preferences, and past events stored directly in Agent state
- Streaming responses using `streamText` from Workers AI
- Optional HTML search via Browser Rendering when configured

The project is intentionally scoped to demonstrate Cloudflare's state, workflow, and AI primitives in a practical, user-centric scenario.

## Architecture

### Core Components

- **Cloudflare Agents / Durable Object (`Chat`)**  
  Manages AI reasoning, tool execution, and persistent state

- **Workers AI (`streamText`)**  
  Streams responses, supports tool calling, and provides model inference

- **Tools (`src/tools.ts`)**  
  - `webSearchRecommendations(query)` – HTML search for related games  
  - `webSearchRules(game)` – Retrieves rulebook or overview content  
  - `getGameState`, `upsertLibrary`, `addPreference`, `addEvent` – Agent-backed state operations

- **React Frontend**  
  A Pages app with:
  - Real-time streaming chat  
  - Collapsible reasoning ("thinking") display  
  - Synchronized state view via `useAgent`

- **Optional Browser Rendering (`MYBROWSER`)**  
  Enables server-side HTML fetch for search tools

## Repository Structure

```
src/
  server.ts       # Agent logic, system prompt, state definitions
  tools.ts        # Search + state tools
  utils.ts        # Tool call helpers
  app.tsx         # UI: chat, streaming, state panel
public/           # Static assets
wrangler.jsonc    # Bindings: AI, Agent DO, MYBROWSER
.dev.vars         # Local secrets (not committed)
```

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure secrets

Create `.dev.vars`:

```
OPENAI_API_KEY=your_key_here
```

### 3. Enable Browser Rendering (optional)

- Ensure Browser Rendering is enabled for your account
- `wrangler.jsonc` includes:

```json
"browser": { "binding": "MYBROWSER" }
```

### 4. Run locally

```bash
npm run dev
```

### 5. Deploy

```bash
npm run deploy
```

## Models and Tooling

- **Default model:** `gpt-4o-2024-11-20`
- Fully compatible alternative for robust tool calling available

Tools auto-execute. Confirmation flows can be added by defining tools without an execute function and implementing a confirmation UI.

## State Management

State is defined in the Agent as:

```typescript
type State = {
  library: string[];
  preferences: string[];
  events: { id: string; title: string; date?: string; games: string[] }[];
};
```

State is:
- Durable across restarts
- Immediately consistent
- Thread-safe
- Synced to all connected clients
- Updated through immutable mutators (`setLibrary`, `addPreference`, `addEvent`, etc.)

A summarized version (`memorySummary`) is injected into the system prompt on each model call, grounding responses in stored user data.

## Frontend

The React UI includes:
- Streaming chat interface
- Collapsible reasoning trace
- Color-neutral layout with gradient accents
- Onboarding suggestions when chat is empty
- Real-time state panel showing library, preferences, and events

## Example Interactions

**Recommendations:**
> "Suggest 3 medium-weight games for 4 players. My library: Catan, Azul, Splendor."

**Rules:**
> "Explain how to play Azul in under 2 minutes."

**Planning:**
> "Plan a session for 5 people tonight from 7–10 pm, prefer light games."

**Invites:**
> "Draft a WhatsApp invite for Saturday at 7 pm using Catan and Coup."

**Memory Updates:**
> "Save my library: Catan, Wingspan, Coup, Azul."  
> "Add preference: no social deduction."

## Notes

- Web search requires `MYBROWSER`. Without it, the search tools return configuration guidance
- Search uses HTML fetch and parsing rather than full puppeteer for simplicity and speed
- An unused `src/index.ts` file exists and can be removed safely
