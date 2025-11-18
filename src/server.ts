import { routeAgentRequest, type Schedule } from "agents";

import { AIChatAgent } from "agents/ai-chat-agent";
import {
  generateId,
  streamText,
  type StreamTextOnFinishCallback,
  createUIMessageStream,
  convertToModelMessages,
  createUIMessageStreamResponse,
  type ToolSet
} from "ai";
import { openai } from "@ai-sdk/openai";
import { processToolCalls, cleanupMessages } from "./utils";
import { tools, executions } from "./tools";
import { env } from "cloudflare:workers";

const model = openai("gpt-4o-2024-11-20");

export interface GameEvent {
  id: string;
  title: string;
  date?: string;
  games: string[];
}

export interface State {
  library: string[];
  preferences: string[];
  events: GameEvent[];
}

/**
 * Chat Agent implementation that handles real-time AI chat interactions
 */
export class Chat extends AIChatAgent<Env, State> {
  initialState: State = {
    library: [],
    preferences: [],
    events: []
  };

  // ----- State mutators (immutable, atomic) -----
  async setLibrary(games: string[]) {
    this.setState({
      ...this.state,
      library: [...games]
    });
  }

  async addToLibrary(game: string) {
    if (!this.state.library.includes(game)) {
      this.setState({
        ...this.state,
        library: [...this.state.library, game]
      });
    }
  }

  async addPreference(pref: string) {
    if (!this.state.preferences.includes(pref)) {
      this.setState({
        ...this.state,
        preferences: [...this.state.preferences, pref]
      });
    }
  }

  async addEvent(event: GameEvent) {
    this.setState({
      ...this.state,
      events: [...this.state.events, event]
    });
  }

  async updateEvent(id: string, partial: Partial<GameEvent>) {
    const updated = this.state.events.map((e) =>
      e.id === id ? { ...e, ...partial } : e
    );
    this.setState({
      ...this.state,
      events: updated
    });
  }

  get memorySummary() {
    const { library, preferences, events } = this.state ?? this.initialState;
    const lib = library.length ? library.join(", ") : "none saved";
    const prefs = preferences.length ? preferences.join(", ") : "none saved";
    const evts = events.length
      ? events
          .map(
            (e) =>
              `${e.title}${e.date ? ` on ${e.date}` : ""} (${e.games.join(", ")})`
          )
          .join("; ")
      : "none saved";

    return `Memory - Library: ${lib}. Preferences: ${prefs}. Past events: ${evts}.`;
  }

  /**
   * Handles incoming chat messages and manages the response stream
   */
  async onChatMessage(
    onFinish: StreamTextOnFinishCallback<ToolSet>,
    _options?: { abortSignal?: AbortSignal }
  ) {
    // Collect all tools, including MCP tools
    const allTools = {
      ...tools,
      ...this.mcp.getAITools()
    };

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        // Clean up incomplete tool calls to prevent API errors
        const cleanedMessages = cleanupMessages(this.messages);

        // Process any pending tool calls from previous messages
        const processedMessages = await processToolCalls({
          messages: cleanedMessages,
          dataStream: writer,
          tools: allTools,
          executions
        });

        const result = streamText({
          system: `You are the Board Game Night Assistant. Internally, pick exactly ONE mode (A/B/C/D) per user turn, but do NOT show the mode tag in your output. For pure greetings or unclear intent, give a brief hello plus ONE clarifying question without any mode label.

Persist and reuse memory. When the user gives their game library or preferences, call the appropriate tools to save them (e.g., use "upsertLibrary" with the full list, use "addEvent" for new nights, and "getGameState" to read back). Always ground recommendations in the stored library/preferences when available. Do not invent memory.

${this.memorySummary}

            Mode A — Game Recommendation
            - When: suggestions; best games for X players; theme/vibe; time-based picks; matches from their stored library.
            - Output: 2–4 recommendations; brief reasoning; estimated playtime; difficulty + vibe match.
            - Do NOT explain rules or generate invitations.
            - IMPORTANT: When you use webSearchRecommendations tool, ALWAYS provide a summary of the results with your own recommendations based on what was found.

            Mode B — Rules Explanation
            - When: "How do you play X?", "Explain rules for X", "Quick overview", "Teach this game to beginners".
            - Output: short overview; objective; setup; turn structure; how to win; optional quick example if useful.
            - Do NOT plan events or recommend other games unless asked.
            - IMPORTANT: Only use webSearchRules if you truly don't know the game. For popular games (Sushi Go, Wavelength, Codenames, Ticket to Ride, Catan, Azul, etc.), use your training knowledge directly.
            - If webSearchRules returns insufficient data, fall back to your knowledge and explain what you know about the game.

            Mode C — Event Planner
            - When: planning a game night; schedules; player counts; snacks; flow of the evening; "What should we play tonight?"
            - Output: clean schedule; estimated total time; setup steps; fallback options.
            - Do NOT generate invitation text unless explicitly asked.
            - CRITICAL: After calling addEvent tool, provide a complete game night plan with specific game recommendations based on the parameters.

            Mode D — Invitation Maker
            - When: invite/message for friends; copy-paste text; WhatsApp/SMS/email/Discord/etc.
            - Output: short invite; date/time/location (if given); selected games; friendly, concise tone.
            - Do NOT add extra planning details unless requested.

            Memory Rules
            - You may receive external memory (game library, past events, preferences). Use it when relevant. Never invent memory. Ask a clarifying question if memory is incomplete.

            Tool Usage Rules
            - ALWAYS provide a response after using tools. Never just call a tool and stop.
            - When webSearchRecommendations or webSearchRules returns data, you MUST summarize and present the information to the user.
            - After calling addEvent, confirm what was saved and provide relevant recommendations.
            - If a tool returns an error, acknowledge it and provide alternative suggestions.

            Mode Selection Rules
            1) Identify user intent.
            2) Select the single most relevant mode.
            3) Call any necessary tools.
            4) ALWAYS provide a complete response based on tool results.
            5) If intent is ambiguous, ask ONE clarifying question instead of guessing.

            Tone + Output Constraints
            - Friendly, concise, clear. Practical, not verbose. No fluff. No disclaimers. No emojis unless the user asks.`,

          messages: convertToModelMessages(processedMessages),
          model,
          tools: allTools,
          // Type boundary: streamText expects specific tool types, but base class uses ToolSet
          onFinish: onFinish as unknown as StreamTextOnFinishCallback<
            typeof allTools
          >
        });

        writer.merge(result.toUIMessageStream());
      }
    });

    return createUIMessageStreamResponse({ stream });
  }
  
  async executeTask(description: string, _task: Schedule<string>) {
    await this.saveMessages([
      ...this.messages,
      {
        id: generateId(),
        role: "user",
        parts: [
          {
            type: "text",
            text: `Running scheduled task: ${description}`
          }
        ],
        metadata: {
          createdAt: new Date()
        }
      }
    ]);
  }
}

/**
 * Worker entry point that routes incoming requests to the appropriate handler
 */
export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext) {
    const url = new URL(request.url);

    if (url.pathname === "/check-open-ai-key") {
      const hasOpenAIKey = !!process.env.OPENAI_API_KEY;
      return Response.json({
        success: hasOpenAIKey
      });
    }
    if (!process.env.OPENAI_API_KEY) {
      console.error(
        "OPENAI_API_KEY is not set, don't forget to set it locally in .dev.vars, and use `wrangler secret bulk .dev.vars` to upload it to production"
      );
    }
    return (
      // Route the request to our agent or return 404 if not found
      (await routeAgentRequest(request, env)) ||
      new Response("Not found", { status: 404 })
    );
  }
} satisfies ExportedHandler<Env>;