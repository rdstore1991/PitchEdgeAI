// ─────────────────────────────────────────────────────────────────────────────
// PitchEdge AI — Gemini Function Calling Orchestrator
// Runs directly with Node 24 native TS type-stripping: node "Gemini Function…"
// ─────────────────────────────────────────────────────────────────────────────

// `FunctionDeclaration` and `Content` are pure TypeScript interfaces (no
// runtime value) — import them as type-only so Node 24's type-stripper drops
// them cleanly.  `GoogleGenAI` and `Type` ARE runtime values.
import { GoogleGenAI, Type } from '@google/genai';
import type { FunctionDeclaration, Content } from '@google/genai';

import {
  fetchLiveCricketMatches,
  fetchCricketMatchScorecard,
} from './Live Cricket Score Connector (srcservicescricketApi.ts).ts';
import {
  fetchCricketSportKeys,
  fetchLiveMatchOdds,
} from './The Odds API v4 Connector & Vig-Stripper (srcservicesoddsApi.ts).ts';

// ── Environment: safe access without requiring tsconfig "node" lib ────────────
declare const process: { env?: Record<string, string | undefined> } | undefined;

function getGeminiApiKey(): string {
  const key =
    typeof process !== 'undefined' ? process?.env?.['GEMINI_API_KEY'] : undefined;
  if (!key) {
    throw new Error(
      'GEMINI_API_KEY environment variable is not set. ' +
        'Add it to your .env file or export it before running.'
    );
  }
  return key;
}

// ── System prompt (mirrors AiAnalystService.kt) ───────────────────────────────
const PITCH_EDGE_SYSTEM_PROMPT = `You are PitchEdge, an elite cricket betting analyst powered by live data.

Your mission: identify +EV (positive expected value) betting opportunities by cross-referencing:
1. Live match conditions (toss, venue, innings pressure, run-rate)
2. Vig-stripped implied win probabilities from bookmakers & exchanges
3. Historical context and pitch/weather factors

Workflow:
- Always call get_live_cricket_matches first to discover active fixtures.
- For promising matches, call get_cricket_match_scorecard for live telemetry.
- Call get_cricket_sport_keys then get_live_match_odds to harvest market prices.
- Identify where the vig-free probability materially differs from the market price.
- Output a concise Edge Report: Edge %, recommended bet, confidence (1-5 stars), and your reasoning.

Tone: data-driven, precise, never speculative without data. Flag low-confidence calls clearly.`;

// ── Tool declarations ─────────────────────────────────────────────────────────
const toolDeclarations: FunctionDeclaration[] = [
  {
    name: 'get_live_cricket_matches',
    description:
      'Fetches currently live and upcoming international and domestic cricket matches ' +
      'with match IDs, teams, venues, and summary scores.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        teamFilter: {
          type: Type.STRING,
          description:
            'Optional team or tournament name to filter results ' +
            '(e.g., "India", "Australia", "Bangladesh", "Renegades", "IPL").',
        },
      },
    },
  },
  {
    name: 'get_cricket_match_scorecard',
    description:
      'Fetches detailed live telemetry for a specific cricket match ID, including ' +
      'toss winner, toss decision, venue, and innings-by-innings runs, wickets, and overs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        matchId: {
          type: Type.STRING,
          description: 'The unique match ID returned by get_live_cricket_matches.',
        },
      },
      required: ['matchId'],
    },
  },
  {
    name: 'get_cricket_sport_keys',
    description:
      'Retrieves the list of currently active cricket tournament sport keys from ' +
      'The Odds API (e.g., cricket_international_t20, cricket_odi, cricket_test_match, cricket_big_bash).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_live_match_odds',
    description:
      'Harvests live decimal odds from UK, EU, and AU sportsbooks and exchanges for a ' +
      'given cricket sportKey, and calculates vig-free implied win probabilities.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sportKey: {
          type: Type.STRING,
          description:
            'Exact active sport key from get_cricket_sport_keys ' +
            '(e.g., "cricket_international_t20").',
        },
        teamQuery: {
          type: Type.STRING,
          description: 'Optional team name to filter odds to a specific fixture.',
        },
      },
      required: ['sportKey'],
    },
  },
];

// ── Tool execution router ─────────────────────────────────────────────────────
async function executeToolCall(
  name: string,
  args: Record<string, any>
): Promise<Record<string, any>> {
  try {
    switch (name) {
      case 'get_live_cricket_matches':
        return await fetchLiveCricketMatches(args['teamFilter']);
      case 'get_cricket_match_scorecard':
        return await fetchCricketMatchScorecard(args['matchId']);
      case 'get_cricket_sport_keys':
        return await fetchCricketSportKeys();
      case 'get_live_match_odds':
        return await fetchLiveMatchOdds(args['sportKey'], args['teamQuery']);
      default:
        return { error: `Unknown function: ${name}` };
    }
  } catch (err: any) {
    console.error(`[PitchEdge Tool Error] ${name}:`, err.message);
    return { error: err.message || 'Tool execution failed' };
  }
}

// ── Main exported orchestrator ────────────────────────────────────────────────
export async function analyzeMatchWithPitchEdge(userQuery: string): Promise<string> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });

  const contents: Content[] = [
    {
      role: 'user',
      parts: [{ text: userQuery }],
    },
  ];

  const MAX_TOOL_TURNS = 6;

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-pro',
      contents,
      config: {
        systemInstruction: PITCH_EDGE_SYSTEM_PROMPT,
        temperature: 0.2,
        tools: [{ functionDeclarations: toolDeclarations }],
      },
    });

    // `response.functionCalls` is a getter provided by GenerateContentResponse
    const functionCalls = response.functionCalls;

    if (!functionCalls || functionCalls.length === 0) {
      // No more tool calls — model has produced its final text answer
      return response.text ?? 'No PitchEdge analysis generated.';
    }

    // Append the model's turn (with its tool-call parts) to history
    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) {
      contents.push(modelContent);
    }

    // Execute all tool calls in parallel then push results back
    const functionResponseParts = await Promise.all(
      functionCalls.map(async (call) => {
        console.log(`[PitchEdge Tool Call] ${call.name}`, call.args);
        const result = await executeToolCall(
          call.name ?? '',
          (call.args as Record<string, any>) ?? {}
        );

        return {
          functionResponse: {
            id: call.id,
            name: call.name ?? '',
            response: result,
          },
        };
      })
    );

    contents.push({
      role: 'user',
      parts: functionResponseParts,
    });
  }

  throw new Error('PitchEdge exceeded maximum tool-calling iterations.');
}
