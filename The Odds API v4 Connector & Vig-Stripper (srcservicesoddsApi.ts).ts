import { apiCache } from './In-Memory TTL Cache (srcutilscache.ts).ts';

declare const process: { env?: Record<string, string | undefined> } | undefined;

const ODDS_BASE_URL = 'https://api.the-odds-api.com/v4';
const REQUEST_TIMEOUT_MS = 20_000;

function getOddsApiKey(): string {
  const apiKey =
    (typeof process !== 'undefined' ? process?.env?.ODDS_API_KEY : undefined)?.trim();
  if (!apiKey) {
    throw new Error('ODDS_API_KEY is missing in environment variables.');
  }
  return apiKey;
}

export interface ActiveSportKey {
  key: string;
  group: string;
  title: string;
  description: string;
  active: boolean;
}

interface OddsApiOutcome {
  name: string;
  price: number;
  point?: number;
}

interface OddsApiMarket {
  key: string;
  outcomes?: OddsApiOutcome[];
}

interface OddsApiBookmaker {
  key?: string;
  title: string;
  markets?: OddsApiMarket[];
}

interface OddsApiEvent {
  id: string;
  sport_key: string;
  sport_title: string;
  commence_time: string;
  home_team: string | null;
  away_team: string | null;
  bookmakers?: OddsApiBookmaker[];
}

interface SpreadQuoteCandidate {
  teamName: string;
  signedPoint: number;
  bestOdds: number;
  bookmaker: string;
}

function isValidPrice(price: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price) && price > 0;
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

export async function fetchCricketSportKeys(): Promise<{ sports: ActiveSportKey[] }> {
  const apiKey = getOddsApiKey();

  const cacheKey = 'pitchedge:oddsapi:cricket_sports';
  const cached = apiCache.get<ActiveSportKey[]>(cacheKey);
  if (cached) return { sports: cached };

  // /v4/sports does not count against usage quota
  const res = await fetch(
    `${ODDS_BASE_URL}/sports/?apiKey=${encodeURIComponent(apiKey)}`,
    { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`The Odds API Sports HTTP Error (${res.status}): ${errText}`);
  }

  const allSports = (await res.json()) as ActiveSportKey[];
  const cricketSports = allSports.filter(
    (s) => (s.group ?? '').toLowerCase() === 'cricket' && Boolean(s.active)
  );

  apiCache.set(cacheKey, cricketSports, 3600);
  return { sports: cricketSports };
}

export async function fetchLiveMatchOdds(
  sportKey: string,
  teamQuery?: string,
  forceRefresh = false
) {
  const apiKey = getOddsApiKey();

  const normalizedSportKey = sportKey?.trim();
  if (!normalizedSportKey) {
    throw new Error('sportKey is required to fetch live match odds.');
  }

  const cacheKey = `pitchedge:oddsapi:odds_v2:${normalizedSportKey}`;
  let events = forceRefresh ? null : apiCache.get<OddsApiEvent[]>(cacheKey);

  if (!events) {
    const encodedSport = encodeURIComponent(normalizedSportKey);
    const encodedKey = encodeURIComponent(apiKey);
    const multiMarketUrl = `${ODDS_BASE_URL}/sports/${encodedSport}/odds/?apiKey=${encodedKey}&regions=uk,eu,au&markets=h2h,totals,spreads&oddsFormat=decimal`;

    let res = await fetch(multiMarketUrl, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (res.status === 422) {
      const fallbackUrl = `${ODDS_BASE_URL}/sports/${encodedSport}/odds/?apiKey=${encodedKey}&regions=uk,eu,au&markets=h2h&oddsFormat=decimal`;
      res = await fetch(fallbackUrl, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    }

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`The Odds API Error (${res.status}): ${errText}`);
    }

    const remainingCredits = res.headers.get('x-requests-remaining');
    if (remainingCredits !== null) {
      console.log(`[PitchEdge - The Odds API] Credits remaining: ${remainingCredits}`);
    }

    events = (await res.json()) as OddsApiEvent[];
    apiCache.set(cacheKey, events, 30);
  }

  const q = teamQuery?.trim().toLowerCase() ?? '';
  const filteredEvents = q
    ? events.filter(
        (e) =>
          (e.home_team ?? '').toLowerCase().includes(q) ||
          (e.away_team ?? '').toLowerCase().includes(q)
      )
    : events;

  // Strip bookmaker vig (overround) and compute true market implied probabilities
  const analyzedEvents = filteredEvents.map((event) => {
    const bestBack: Record<string, { price: number; bookmaker: string }> = {};
    const exchangeLay: Record<string, { price: number; exchange: string }> = {};
    const totalsByPoint = new Map<
      number,
      Record<string, { price: number; bookmaker: string }>
    >();
    const spreadsByAbs = new Map<number, Map<string, SpreadQuoteCandidate>>();
    let bookmakerCount = 0;

    for (const bookie of event.bookmakers ?? []) {
      const bookieKey = (bookie.key ?? '').toLowerCase();
      const isExchange =
        bookieKey.includes('betfair') ||
        bookieKey.includes('smarkets') ||
        bookieKey.includes('matchbook');

      const h2hMarket = bookie.markets?.find((m) => m.key === 'h2h');
      const layMarket = bookie.markets?.find((m) => m.key === 'h2h_lay');
      const totalsMarket = bookie.markets?.find((m) => m.key === 'totals');
      const spreadsMarket = bookie.markets?.find((m) => m.key === 'spreads');

      if (h2hMarket?.outcomes?.length) {
        bookmakerCount++;
        for (const outcome of h2hMarket.outcomes) {
          if (!outcome.name || !isValidPrice(outcome.price)) continue;
          if (!bestBack[outcome.name] || outcome.price > bestBack[outcome.name].price) {
            bestBack[outcome.name] = {
              price: outcome.price,
              bookmaker: bookie.title,
            };
          }
          if (isExchange) {
            const layEst = round2(outcome.price + 0.02);
            if (!exchangeLay[outcome.name] || layEst < exchangeLay[outcome.name].price) {
              exchangeLay[outcome.name] = {
                price: layEst,
                exchange: bookie.title,
              };
            }
          }
        }
      }

      if (layMarket?.outcomes?.length) {
        for (const outcome of layMarket.outcomes) {
          if (!outcome.name || !isValidPrice(outcome.price)) continue;
          if (!exchangeLay[outcome.name] || outcome.price < exchangeLay[outcome.name].price) {
            exchangeLay[outcome.name] = {
              price: outcome.price,
              exchange: bookie.title,
            };
          }
        }
      }

      if (totalsMarket?.outcomes?.length) {
        for (const outcome of totalsMarket.outcomes) {
          if (
            !outcome.name ||
            !isValidPrice(outcome.price) ||
            typeof outcome.point !== 'number' ||
            !Number.isFinite(outcome.point)
          ) {
            continue;
          }
          let sideMap = totalsByPoint.get(outcome.point);
          if (!sideMap) {
            sideMap = {};
            totalsByPoint.set(outcome.point, sideMap);
          }
          if (!sideMap[outcome.name] || outcome.price > sideMap[outcome.name].price) {
            sideMap[outcome.name] = {
              price: outcome.price,
              bookmaker: bookie.title,
            };
          }
        }
      }

      if (spreadsMarket?.outcomes?.length) {
        for (const outcome of spreadsMarket.outcomes) {
          if (
            !outcome.name ||
            !isValidPrice(outcome.price) ||
            typeof outcome.point !== 'number' ||
            !Number.isFinite(outcome.point)
          ) {
            continue;
          }
          const absLine = Math.abs(outcome.point);
          let lineMap = spreadsByAbs.get(absLine);
          if (!lineMap) {
            lineMap = new Map<string, SpreadQuoteCandidate>();
            spreadsByAbs.set(absLine, lineMap);
          }
          const key = `${outcome.name}|${outcome.point}`;
          const prev = lineMap.get(key);
          if (!prev || outcome.price > prev.bestOdds) {
            lineMap.set(key, {
              teamName: outcome.name,
              signedPoint: outcome.point,
              bestOdds: outcome.price,
              bookmaker: bookie.title,
            });
          }
        }
      }
    }

    const rawImpliedEntries = Object.entries(bestBack).map(([name, info]) => ({
      name,
      bestOdds: info.price,
      bookmaker: info.bookmaker,
      rawImpliedProb: 1 / info.price,
    }));

    const totalImpliedSum = rawImpliedEntries.reduce(
      (sum, item) => sum + item.rawImpliedProb,
      0
    );

    const overroundPercent =
      totalImpliedSum > 0 ? round2((totalImpliedSum - 1) * 100) : 0;

    const marketProbabilities = rawImpliedEntries.map((item) => ({
      selection: item.name,
      bestBackOdds: item.bestOdds,
      bestBookmaker: item.bookmaker,
      exchangeLayOdds: exchangeLay[item.name]?.price ?? null,
      rawImpliedPercent: round2(item.rawImpliedProb * 100),
      trueVigFreeMarketPercent:
        totalImpliedSum > 0
          ? round2((item.rawImpliedProb / totalImpliedSum) * 100)
          : 0,
    }));

    const totalsMarkets = Array.from(totalsByPoint.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([linePoint, sideMap]) => {
        const entries = Object.entries(sideMap).map(([side, info]) => ({
          side,
          bestOdds: info.price,
          bookmaker: info.bookmaker,
          rawImpliedProb: 1 / info.price,
        }));
        const sumRaw = entries.reduce((sum, item) => sum + item.rawImpliedProb, 0);
        return {
          linePoint,
          marketOverroundPercent: sumRaw > 0 ? round2((sumRaw - 1) * 100) : 0,
          outcomes: entries.map((item) => ({
            selection: `${item.side} ${linePoint}`,
            side: item.side,
            linePoint,
            bestBackOdds: item.bestOdds,
            bestBookmaker: item.bookmaker,
            rawImpliedPercent: round2(item.rawImpliedProb * 100),
            trueVigFreeMarketPercent:
              sumRaw > 0 ? round2((item.rawImpliedProb / sumRaw) * 100) : 0,
          })),
        };
      });

    const spreadsMarkets = Array.from(spreadsByAbs.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([absSpread, lineMap]) => {
        const entries = Array.from(lineMap.values()).map((cand) => ({
          cand,
          rawImpliedProb: 1 / cand.bestOdds,
        }));
        const sumRaw = entries.reduce((sum, item) => sum + item.rawImpliedProb, 0);
        return {
          absSpread,
          marketOverroundPercent: sumRaw > 0 ? round2((sumRaw - 1) * 100) : 0,
          outcomes: entries.map(({ cand, rawImpliedProb }) => {
            const signedStr =
              cand.signedPoint > 0 ? `+${cand.signedPoint}` : `${cand.signedPoint}`;
            return {
              selection: `${cand.teamName} ${signedStr}`,
              linePoint: cand.signedPoint,
              bestBackOdds: cand.bestOdds,
              bestBookmaker: cand.bookmaker,
              rawImpliedPercent: round2(rawImpliedProb * 100),
              trueVigFreeMarketPercent:
                sumRaw > 0 ? round2((rawImpliedProb / sumRaw) * 100) : 0,
            };
          }),
        };
      });

    return {
      eventId: event.id,
      sportKey: event.sport_key,
      sportTitle: event.sport_title,
      commenceTime: event.commence_time,
      homeTeam: event.home_team ?? '',
      awayTeam: event.away_team ?? '',
      marketOverroundPercent: overroundPercent,
      marketProbabilities,
      totalsMarkets,
      spreadsMarkets,
      bookmakerCount,
    };
  });

  return {
    sportKey: normalizedSportKey,
    eventsFound: analyzedEvents.length,
    events: analyzedEvents,
  };
}
