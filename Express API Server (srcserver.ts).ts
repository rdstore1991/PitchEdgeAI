import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import cors from 'cors';
import { fetchLiveCricketMatches } from './Live Cricket Score Connector (srcservicescricketApi.ts).ts';
import {
  fetchCricketSportKeys,
  fetchLiveMatchOdds,
} from './The Odds API v4 Connector & Vig-Stripper (srcservicesoddsApi.ts).ts';
import { analyzeMatchWithPitchEdge } from './Gemini Function Calling Orchestrator (srcagentpitchEdgeAnalyst.ts).ts';
import { usersRouter } from './src/routes/users.ts';
import { cricketRouter } from './src/routes/cricket.ts';
import { sendProblem } from './src/utils/problemDetails.ts';

dotenv.config();
if (!process.env.CRIC_API_KEY && !process.env.ODDS_API_KEY) {
  dotenv.config({ path: '.env.example' });
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json());

// Root landing page & health endpoint (prevents "Cannot GET /")
app.get('/', (req: Request, res: Response) => {
  const payload = {
    service: 'PitchEdge AI & User Service API',
    status: 'ok',
    docs: '/docs',
    openapi: '/openapi.yaml',
    endpoints: {
      users: '/api/v1/users',
      currentUser: '/api/v1/users/me',
      matches: '/api/v1/matches',
      scorecard: '/api/v1/matches/:matchId/scorecard',
      oddsSports: '/api/v1/odds/sports',
      odds: '/api/v1/odds',
      analyze: '/api/v1/analyze',
    },
  };

  if (req.headers.accept?.includes('text/html')) {
    return res.type('text/html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PitchEdge AI — Sports & User API</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #0b1120; color: #e2e8f0; margin: 0; padding: 2.5rem; line-height: 1.6; }
      .card { max-width: 720px; margin: 0 auto; background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 2rem; }
      h1 { margin-top: 0; color: #38bdf8; }
      a { color: #38bdf8; text-decoration: none; }
      a:hover { text-decoration: underline; }
      ul { padding-left: 1.25rem; }
      li { margin: 0.4rem 0; }
      code { background: #1e293b; padding: 0.15rem 0.4rem; border-radius: 4px; color: #f8fafc; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>PitchEdge AI &amp; User Service API</h1>
      <p>Server is running. Explore the interactive documentation or test live endpoints:</p>
      <ul>
        <li><a href="/docs"><strong>/docs</strong></a> — Interactive OpenAPI 3.1 API Reference</li>
        <li><a href="/openapi.yaml"><code>GET /openapi.yaml</code></a> — OpenAPI 3.1 Specification</li>
        <li><a href="/api/v1/matches"><code>GET /api/v1/matches</code></a> — Live &amp; upcoming cricket matches (CricAPI)</li>
        <li><a href="/api/v1/odds/sports"><code>GET /api/v1/odds/sports</code></a> — Active cricket sport keys (The Odds API v4)</li>
        <li><a href="/api/v1/odds"><code>GET /api/v1/odds</code></a> — Live decimal odds &amp; vig-free probabilities</li>
        <li><a href="/api/v1/users"><code>GET /api/v1/users</code></a> — User Service (CRUD + cursor pagination)</li>
        <li><code>POST /api/v1/analyze</code> — PitchEdge AI match edge analysis</li>
      </ul>
    </div>
  </body>
</html>`);
  }

  return res.json(payload);
});

app.get('/health', (_req: Request, res: Response) => {
  return res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Endpoint 1: Live & upcoming cricket matches feed for PitchEdge UI Sidebar
app.get('/api/matches', async (req: Request, res: Response) => {
  try {
    const team = typeof req.query.team === 'string' ? req.query.team : undefined;
    const data = await fetchLiveCricketMatches(team);
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch matches' });
  }
});

// Endpoint 2: Active cricket sport keys & vig-stripped live odds from The Odds API v4
app.get('/api/odds', async (req: Request, res: Response) => {
  try {
    const requestedKey =
      typeof req.query.sportKey === 'string' ? req.query.sportKey.trim() : '';
    const team = typeof req.query.team === 'string' ? req.query.team : undefined;

    let sportKey = requestedKey;
    if (!sportKey) {
      const { sports } = await fetchCricketSportKeys();
      if (sports.length === 0) {
        return res.json({ sportKey: null, eventsFound: 0, events: [] });
      }
      sportKey = sports[0].key;
    }

    const odds = await fetchLiveMatchOdds(sportKey, team);
    res.json(odds);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch odds' });
  }
});

// Endpoint 3: PitchEdge AI Analysis — Gemini Function Calling Orchestrator
// Requires GEMINI_API_KEY env var. Falls back to raw data snapshot if not set.
app.post('/api/analyze', async (req: Request, res: Response) => {
  try {
    const { query } = req.body ?? {};
    if (!query || typeof query !== 'string') {
      return res
        .status(400)
        .json({ error: 'Provide a valid "query" string in the request body.' });
    }

    // If GEMINI_API_KEY is present, run the full AI orchestrator
    if (process.env.GEMINI_API_KEY) {
      const analysis = await analyzeMatchWithPitchEdge(query);
      return res.json({ app: 'PitchEdge', query, analysis });
    }

    // Fallback: return raw data snapshot (no Gemini key configured)
    const [matches, sportsRes] = await Promise.all([
      fetchLiveCricketMatches(query),
      fetchCricketSportKeys(),
    ]);
    const firstSport = sportsRes.sports[0]?.key;
    const odds = firstSport
      ? await fetchLiveMatchOdds(firstSport, query)
      : { sportKey: null, eventsFound: 0, events: [] };

    res.json({
      app: 'PitchEdge',
      query,
      note: 'Set GEMINI_API_KEY for AI-powered edge analysis. Showing raw data snapshot.',
      matches,
      odds,
    });
  } catch (error: any) {
    console.error('[PitchEdge Analyze Error]:', error);
    res.status(500).json({ error: error?.message || 'Analysis failed' });
  }
});

// Versioned v1 REST API routers (User Service + Cricket/Odds/Analyze)
app.use('/api/v1/users', usersRouter);
app.use('/api/v1', cricketRouter);

// Serve OpenAPI 3.1 specification and interactive Scalar API docs
app.get('/openapi.yaml', (_req: Request, res: Response) => {
  const specPath = path.resolve(process.cwd(), 'openapi.yaml');
  if (!fs.existsSync(specPath)) {
    return res.status(404).json({ error: 'openapi.yaml not found' });
  }
  return res.type('application/yaml').sendFile(specPath);
});

app.get('/docs', (_req: Request, res: Response) => {
  return res.type('text/html').send(`<!doctype html>
<html>
  <head>
    <title>PitchEdge AI — API Reference</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <script id="api-reference" data-url="/openapi.yaml"></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </body>
</html>`);
});

// 404 handler for unknown API routes
app.use('/api', (req: Request, res: Response) => {
  return sendProblem(
    res,
    404,
    'Not Found',
    `Route ${req.method} ${req.originalUrl} does not exist.`,
    req.originalUrl
  );
});

// Global error handler (malformed JSON & unexpected errors)
app.use(
  (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      return sendProblem(
        res,
        400,
        'Bad Request',
        'Malformed JSON in request body.',
        req.originalUrl
      );
    }
    const message =
      err instanceof Error ? err.message : 'Internal Server Error';
    return sendProblem(res, 500, 'Internal Server Error', message, req.originalUrl);
  }
);

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const server = app.listen(PORT, HOST, () => {
  console.log(`PitchEdge Sports Backend running on http://${HOST}:${PORT}`);
  console.log(`Interactive API Docs available at http://${HOST}:${PORT}/docs`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}. Closing HTTP server gracefully...`);
  server.close((err) => {
    if (err) {
      console.error('Error during server shutdown:', err);
      process.exit(1);
    }
    console.log('HTTP server closed.');
    process.exit(0);
  });

  // Force exit if connections do not drain within 10 seconds.
  setTimeout(() => {
    console.error('Graceful shutdown timed out; forcing exit.');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
