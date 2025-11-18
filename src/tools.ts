/**
 * Tool definitions for the AI chat agent
 * Tools can either require human confirmation or execute automatically
 */
import { tool, type ToolSet } from "ai";
import { z } from "zod/v3";
import type { Chat } from "./server";
import { getCurrentAgent } from "agents";
import puppeteer from "@cloudflare/puppeteer";

const webSearchRecommendations = tool({
  description:
    "Search the web for board game recommendations given a query (e.g., player count, theme). Returns parsed search results.",
  inputSchema: z.object({
    query: z
      .string()
      .describe("Search query, e.g. 'best 2-player tile-laying games'"),
  }),
  execute: async ({ query }) => {
    const { agent } = getCurrentAgent<Chat>();
    const browserBinding = (agent as any)?.env?.MYBROWSER as Fetcher | undefined;
    
    if (!browserBinding) {
      return "Browser binding not configured. Using knowledge cutoff recommendations instead.";
    }

    try {
      const browser = await puppeteer.launch(browserBinding);
      const page = await browser.newPage();
      
      // Use a simpler, more reliable search on BGG's geekmarket/browse
      const searchUrl = `https://boardgamegeek.com/search/boardgame?q=${encodeURIComponent(query)}`;
      await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 15000 });

      await page.waitForSelector("body", { timeout: 5000 });

      // Extract game titles from search results
      const results = await page.evaluate(() => {
        const games: Array<{ title: string; info?: string }> = [];
        
        // Look for result rows in the search page
        const rows = document.querySelectorAll('tr[id^="row_"]');
        
        rows.forEach((row, index) => {
          if (index < 8) { // Get top 8 results
            const link = row.querySelector('a.primary');
            const title = link?.textContent?.trim() || "";
            
            // Get any additional info (year, rating, etc)
            const cells = row.querySelectorAll('td');
            let info = "";
            cells.forEach(cell => {
              const text = cell.textContent?.trim();
              if (text && text.match(/\d{4}/)) { // Year
                info += text + " ";
              }
            });
            
            if (title) {
              games.push({ title, info: info.trim() || undefined });
            }
          }
        });

        return games;
      });

      await browser.close();

      if (results.length === 0) {
        return `No results found on BGG for "${query}". This might be too specific. Try broader terms or use your knowledge of popular games matching this criteria.`;
      }

      return JSON.stringify({
        query,
        count: results.length,
        games: results
      }, null, 2);
    } catch (error) {
      console.error("Web search error:", error);
      return `Web search failed: ${error instanceof Error ? error.message : "Unknown error"}. Please recommend games from your knowledge instead.`;
    }
  },
});

const webSearchRules = tool({
  description:
    "Search BoardGameGeek for a specific game's information. Returns title, player count, playtime, and description. Use this ONLY if you don't already know the game rules.",
  inputSchema: z.object({
    game: z.string().describe("Exact board game name"),
  }),
  execute: async ({ game }) => {
    const { agent } = getCurrentAgent<Chat>();
    const browserBinding = (agent as any)?.env?.MYBROWSER as Fetcher | undefined;
    
    if (!browserBinding) {
      return `Browser binding not configured. Please explain the rules of "${game}" using your training knowledge instead.`;
    }

    try {
      const browser = await puppeteer.launch(browserBinding);
      const page = await browser.newPage();
      
      // Direct search for the game
      const searchUrl = `https://boardgamegeek.com/geeksearch.php?action=search&objecttype=boardgame&q=${encodeURIComponent(game)}`;
      await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 15000 });

      // Find first game result link
      const gameHref = await page.evaluate(() => {
        const firstLink = document.querySelector('table#collectionitems tr td a');
        return firstLink?.getAttribute('href') || null;
      });

      if (!gameHref) {
        await browser.close();
        return `Could not find "${game}" on BoardGameGeek. Please provide rules based on your knowledge of this game, or suggest the user verify the game name.`;
      }

      // Navigate to game page
      const fullUrl = gameHref.startsWith('http') ? gameHref : `https://boardgamegeek.com${gameHref}`;
      await page.goto(fullUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
      
      await page.waitForSelector('body', { timeout: 5000 });

      // Extract basic game info
      const gameInfo = await page.evaluate(() => {
        // Get title
        const titleEl = document.querySelector('h1 a, h1');
        const title = titleEl?.textContent?.trim() || "";
        
        // Get stats from the game details section
        const statsDiv = document.querySelector('div.gameplay-item-primary, div.game-header-body');
        const statsText = statsDiv?.textContent || "";
        
        // Try to extract player count and time
        const playersMatch = statsText.match(/(\d+[-–]\d+|\d+\+?)\s*players?/i);
        const timeMatch = statsText.match(/(\d+[-–]\d+|\d+)\s*min/i);
        
        // Get description - try multiple selectors
        let description = "";
        const descSelectors = [
          'div.game-header-description',
          'article.game-description',
          'div[itemprop="description"]',
          'div.fr-view'
        ];
        
        for (const selector of descSelectors) {
          const el = document.querySelector(selector);
          if (el) {
            description = el.textContent?.trim().slice(0, 600) || "";
            if (description.length > 50) break; // Found good description
          }
        }
        
        return {
          title,
          players: playersMatch ? playersMatch[0] : "Unknown",
          playTime: timeMatch ? timeMatch[0] : "Unknown",
          description: description || "No description available",
          url: window.location.href
        };
      });

      await browser.close();

      // If we got minimal info, indicate that
      if (gameInfo.description === "No description available" || gameInfo.description.length < 50) {
        return JSON.stringify({
          ...gameInfo,
          note: "Limited information retrieved. Recommend using your knowledge to explain the rules."
        }, null, 2);
      }

      return JSON.stringify(gameInfo, null, 2);
    } catch (error) {
      console.error("Rules search error:", error);
      return `Failed to fetch rules for "${game}" from BGG: ${error instanceof Error ? error.message : "Unknown error"}. Please explain the rules using your training knowledge instead.`;
    }
  },
});

const getGameState = tool({
  description: "Fetch stored game library, preferences, and past events",
  inputSchema: z.object({}),
  execute: async () => {
    const { agent } = getCurrentAgent<Chat>();
    const state = agent?.state || agent?.initialState;
    return state;
  },
});

const upsertLibrary = tool({
  description: "Replace the saved game library with the provided list",
  inputSchema: z.object({
    games: z.array(z.string()).describe("Full list of owned games"),
  }),
  execute: async ({ games }) => {
    const { agent } = getCurrentAgent<Chat>();
    if (!agent) return "Agent unavailable";
    await agent.setLibrary(
      Array.from(new Set(games.map((g) => g.trim()).filter(Boolean)))
    );
    return agent.state;
  },
});

const addPreference = tool({
  description: "Add a new preference or dislike",
  inputSchema: z.object({
    preference: z
      .string()
      .describe("Preference, e.g., 'no social deduction'"),
  }),
  execute: async ({ preference }) => {
    const { agent } = getCurrentAgent<Chat>();
    if (!agent) return "Agent unavailable";
    await agent.addPreference(preference);
    return agent.state;
  },
});

const addEvent = tool({
  description: "Append a past or planned game night event to memory",
  inputSchema: z.object({
    title: z.string(),
    date: z.string().optional(),
    games: z.array(z.string()).default([]),
  }),
  execute: async ({ title, date, games }) => {
    const { agent } = getCurrentAgent<Chat>();
    if (!agent) return "Agent unavailable";
    await agent.addEvent({
      id: crypto.randomUUID(),
      title,
      date,
      games,
    });
    return agent.state;
  },
});

export const tools = {
  webSearchRecommendations,
  webSearchRules,
  getGameState,
  upsertLibrary,
  addPreference,
  addEvent,
} satisfies ToolSet;

export const executions = {};