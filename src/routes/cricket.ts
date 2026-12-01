import { Router, type Request, type Response } from 'express';
import {
  fetchCricketMatchScorecard,
  fetchLiveCricketMatches,
} from '../../Live Cricket Score Connector (srcservicescricketApi.ts).ts';
import {
  fetchCricketSportKeys,
  fetchLiveMatchOdds,
} from '../../The Odds API v4 Connector & Vig-Stripper (srcservicesoddsApi.ts).ts';
import { analyzeMatchWithPitchEdge } from '../../Gemini Function Calling Orchestrator (srcagentpitchEdgeAnalyst.ts).ts';
import { sendProblem } from '../utils/problemDetails.ts';

export const cricketRouter = Router();

// GET /api/v1/matches — Live & upcoming cricket matches from CricAPI
cricketRouter.get('/matches', async (req: Request, res: Response) => {
  try {
    const team = typeof req.query.team === 'string' ? req.query.team : undefined;
    const data = await fetchLiveCricketMatches(team);
    return res.json(data);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Failed to fetch matches';
    return sendProblem(res, 502, 'Upstream Cricket API Error', message, req.originalUrl);
  }
});

// GET /api/v1/matches/:matchId/scorecard — Live scorecard for a match
cricketRouter.get(
  '/matches/:matchId/scorecard',
  async (req: Request, res: Response) => {
    try {
      const matchId = req.params.matchId?.trim();
      if (!matchId) {
        return sendProblem(
          res,
          422,
          'Validation Failed',
          'Path parameter "matchId" is required.',
          req.originalUrl,
          [{ field: 'matchId', message: 'Must be a non-empty string' }]
        );
      }

      const scorecard = await fetchCricketMatchScorecard(matchId);
      return res.json(scorecard);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Failed to fetch scorecard';
      const status = message.toLowerCase().includes('not found') ? 404 : 502;
      return sendProblem(
        res,
        status,
        status === 404 ? 'Not Found' : 'Upstream Cricket API Error',
        message,
        req.originalUrl
      );
    }
  }
);

// GET /api/v1/odds/sports — Active cricket sport keys from The Odds API v4
cricketRouter.get('/odds/sports', async (req: Request, res: Response) => {
  try {
    const data = await fetchCricketSportKeys();
    return res.json(data);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Failed to fetch cricket sport keys';
    return sendProblem(res, 502, 'Upstream Odds API Error', message, req.originalUrl);
  }
});

// GET /api/v1/odds — Live decimal odds & vig-free probabilities
cricketRouter.get('/odds', async (req: Request, res: Response) => {
  try {
    const requestedKey =
      typeof req.query.sportKey === 'string' ? req.query.sportKey.trim() : '';
    const team = typeof req.query.team === 'string' ? req.query.team : undefined;
    const refresh = req.query.refresh === 'true';

    let sportKey = requestedKey;
    if (!sportKey) {
      const { sports } = await fetchCricketSportKeys();
      if (sports.length === 0) {
        return res.json({ sportKey: null, eventsFound: 0, events: [] });
      }
      sportKey = sports[0].key;
    }

    const odds = await fetchLiveMatchOdds(sportKey, team, refresh);
    return res.json(odds);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Failed to fetch odds';
    return sendProblem(res, 502, 'Upstream Odds API Error', message, req.originalUrl);
  }
});

// POST /api/v1/analyze — PitchEdge AI analysis or raw snapshot fallback
cricketRouter.post('/analyze', async (req: Request, res: Response) => {
  try {
    const { query } = (req.body ?? {}) as { query?: unknown };
    if (!query || typeof query !== 'string' || !query.trim()) {
      return sendProblem(
        res,
        422,
        'Validation Failed',
        'Provide a valid non-empty "query" string in the request body.',
        req.originalUrl,
        [{ field: 'query', message: 'Must be a non-empty string' }]
      );
    }

    const trimmedQuery = query.trim();
    if (process.env.GEMINI_API_KEY) {
      const analysis = await analyzeMatchWithPitchEdge(trimmedQuery);
      return res.json({ app: 'PitchEdge', query: trimmedQuery, analysis });
    }

    const [matches, sportsRes] = await Promise.all([
      fetchLiveCricketMatches(trimmedQuery),
      fetchCricketSportKeys(),
    ]);
    const firstSport = sportsRes.sports[0]?.key;
    const odds = firstSport
      ? await fetchLiveMatchOdds(firstSport, trimmedQuery)
      : { sportKey: null, eventsFound: 0, events: [] };

    return res.json({
      app: 'PitchEdge',
      query: trimmedQuery,
      note: 'Set GEMINI_API_KEY for AI-powered edge analysis. Showing raw data snapshot.',
      matches,
      odds,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Analysis failed';
    return sendProblem(res, 500, 'Analysis Error', message, req.originalUrl);
  }
});
