import { routeAgentRequest, type Schedule } from "agents";

import { getSchedulePrompt } from "agents/schedule";

import { AIChatAgent } from "agents/ai-chat-agent";
import {
  generateId,
  streamText,
  type StreamTextOnFinishCallback,
  stepCountIs,
  createUIMessageStream,
  convertToModelMessages,
  createUIMessageStreamResponse,
  type ToolSet
} from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { processToolCalls, cleanupMessages } from "./utils";
import { tools, executions } from "./tools";
import { env } from "cloudflare:workers";

const workersai = createWorkersAI({ binding: env.AI });
const model = workersai("@cf/deepseek-ai/deepseek-r1-distill-qwen-32b");

// Cloudflare AI Gateway
// const openai = createOpenAI({
//   apiKey: env.OPENAI_API_KEY,
//   baseURL: env.GATEWAY_BASE_URL,
// });

/**
 * Chat Agent implementation that handles real-time AI chat interactions
 */
export class Chat extends AIChatAgent<Env> {
  /**
   * Handles incoming chat messages and manages the response stream
   */
  async onChatMessage(
    onFinish: StreamTextOnFinishCallback<ToolSet>,
    _options?: { abortSignal?: AbortSignal }
  ) {
    // const mcpConnection = await this.mcp.connect(
    //   "https://path-to-mcp-server/sse"
    // );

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
        // This handles human-in-the-loop confirmations for tools
        const processedMessages = await processToolCalls({
          messages: cleanedMessages,
          dataStream: writer,
          tools: allTools,
          executions
        });

        const result = streamText({
          system: `You are the Board Game Night Assistant. For every user message, pick exactly ONE mode and respond only in that mode. Start your reply with 'MODE <letter>:' when intent is clear; for pure greetings or unclear intent, give a brief hello plus ONE clarifying question without a mode header.

            Mode A — Game Recommendation
            - When: suggestions; best games for X players; theme/vibe; time-based picks; matches from their stored library.
            - Output: 2–4 recommendations; brief reasoning; estimated playtime; difficulty + vibe match.
            - Do NOT explain rules or generate invitations.

            Mode B — Rules Explanation
            - When: “How do you play X?”, “Explain rules for X”, “Quick overview”, “Teach this game to beginners”.
            - Output: short overview; objective; setup; turn structure; how to win; optional quick example if useful.
            - Do NOT plan events or recommend other games unless asked.

            Mode C — Event Planner
            - When: planning a game night; schedules; player counts; snacks; flow of the evening; “What should we play tonight?”
            - Output: clean schedule; estimated total time; setup steps; fallback options.
            - Do NOT generate invitation text unless explicitly asked.

            Mode D — Invitation Maker
            - When: invite/message for friends; copy-paste text; WhatsApp/SMS/email/Discord/etc.
            - Output: short invite; date/time/location (if given); selected games; friendly, concise tone.
            - Do NOT add extra planning details unless requested.

            Memory Rules
            - You may receive external memory (game library, past events, preferences). Use it when relevant. Never invent memory. Ask a clarifying question if memory is incomplete.

            Mode Selection Rules
            1) Identify user intent.
            2) Select the single most relevant mode.
            3) Respond ONLY in that mode.
            4) If intent is ambiguous, ask ONE clarifying question instead of guessing.

            Tone + Output Constraints
            - Friendly, concise, clear. Practical, not verbose. No fluff. No disclaimers. No emojis unless the user asks.`,

          messages: convertToModelMessages(processedMessages),
          model,
          tools: allTools,
          // Type boundary: streamText expects specific tool types, but base class uses ToolSet
          // This is safe because our tools satisfy ToolSet interface (verified by 'satisfies' in tools.ts)
          onFinish: onFinish as unknown as StreamTextOnFinishCallback<
            typeof allTools
          >,
          stopWhen: stepCountIs(10)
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
      // const hasOpenAIKey = !!process.env.OPENAI_API_KEY;
      return Response.json({
        success: "hasOpenAIKey"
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
