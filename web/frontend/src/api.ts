import type { Analysis, HistoryItem, LastMatch, League, LeagueTotal, Meta, SyncState } from "./types";

const toUnix = (date: Date) => Math.floor(date.getTime() / 1000);

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail ?? `${response.status} ${response.statusText}`);
  }
  return response.json();
}

export const fetchLastMatches = (start: Date, end: Date) =>
  request<LastMatch[]>(`/api/last-matches?start=${toUnix(start)}&end=${toUnix(end)}`);

export const fetchHistory = (start: Date, end: Date) =>
  request<HistoryItem[]>(`/api/history?start=${toUnix(start)}&end=${toUnix(end)}`);

/** The history page's quick filters, as the backend stores them. */
export interface StoredFilter<F> {
  id: number;
  filters: F;
  /** The dot colour of a default-pattern filter, null for the default one. */
  color?: string | null;
  /** Unix time the filter was saved */
  created_at?: number;
}

export const fetchSavedFilters = <F>() => request<StoredFilter<F>[]>("/api/saved-filters");

/** Saves a quick filter; one already saved with the same values comes back as it is. */
export const createSavedFilter = <F>(filters: F) =>
  request<StoredFilter<F>>("/api/saved-filters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(filters),
  });

export const setSavedFilterColor = <F>(id: number, color: string | null) =>
  request<StoredFilter<F>>(`/api/saved-filters/${id}/color`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ color }),
  });

export const deleteSavedFilter = (id: number) =>
  request<{ deleted: boolean }>(`/api/saved-filters/${id}`, { method: "DELETE" });

export const fetchMeta =() => request<Meta>("/api/meta");

export const startSync = () => request<SyncState>("/api/sync", { method: "POST" });

export const fetchSync = () => request<SyncState>("/api/sync");

/** force: read Soccerway's odds again for every match shown, however fresh (the Refresh button). */
export const fetchOdds = (start: Date, end: Date, force = false) =>
  request<{ fetched: number; errors: string[] }>(
    `/api/odds?start=${toUnix(start)}&end=${toUnix(end)}${force ? "&force=true" : ""}`,
    { method: "POST" },
  );

export const saveManualOdds = (fixtureId: number, favourite: "home" | "away", odds: number) =>
  request<{ saved: boolean }>(`/api/manual-odds/${fixtureId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favourite, odds }),
  });

export const deleteManualOdds = (fixtureId: number) =>
  request<{ deleted: boolean }>(`/api/manual-odds/${fixtureId}`, { method: "DELETE" });

export const refreshRange = (start: Date, end: Date) =>
  request<{ updated: number }>(`/api/refresh?start=${toUnix(start)}&end=${toUnix(end)}`, { method: "POST" });

/** A team's goals once the match is finished, -1 before (live matches included). */
const finalScore = (m: LastMatch, goals: number | null) => (m.phase === "finished" && goals != null ? goals : -1);

/** Pick codes as the el Torneo server names them. */
const BET_CODES: Record<string, "w1" | "w2" | "x1" | "x2"> = { W1: "w1", W2: "w2", "1X": "x1", X2: "x2" };

const flipResult = (r: "won" | "lost" | null | undefined) => (r === "won" ? "lost" : r === "lost" ? "won" : null);

/** The match as the el Torneo server takes it (the backend adds the teams' short names), with its
 *  prediction: the pick, its odds, the amount staked and whether it came in yet. With reverse, the
 *  opposite pick (W1 <-> X2, W2 <-> 1X) at its own odds, as the Bad page shows it: it wins exactly
 *  when the original loses. */
export const publishMatch = (m: LastMatch, amount: number, reverse = false) => {
  const p = m.prediction;
  if (!p || p.pending_rebuild || !p.code || p.odds == null) throw new Error("No full prediction to publish");
  if (reverse && (!p.reverse?.code || p.reverse.odds == null)) throw new Error("The reverse pick has no odds");
  const code = reverse ? p.reverse!.code : p.code;
  const odd = reverse ? p.reverse!.odds! : p.odds;
  const status = (reverse ? flipResult(p.result) : p.result) ?? "pending";
  const bet = BET_CODES[code];
  if (!bet) throw new Error(`Unknown pick code ${code}`);
  return request<{ status: number; response: string; sent: Record<string, unknown> }>("/api/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      matchId: m.fixture_id,
      country: m.league.country ?? "",
      round: m.round,
      date: m.kickoff * 1000,
      leagueId: m.league.id,
      leagueName: m.league.name,
      team1Id: m.home.id,
      team1Name: m.home.name,
      team2Id: m.away.id,
      team2Name: m.away.name,
      team1Score: finalScore(m, m.home.goals),
      team2Score: finalScore(m, m.away.goals),
      prediction: { bet, odd, amount, status },
    }),
  });
};

/** Posts the match's pick to the Telegram channel. */
export const postToTelegram = (m: LastMatch, amount: number) => {
  const p = m.prediction;
  if (!p || p.pending_rebuild || !p.code || p.odds == null) throw new Error("No full prediction to post");
  return request<{ message_id: number; image: boolean }>(`/api/telegram/${m.fixture_id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: p.code, odds: p.odds, amount }),
  });
};

export const deleteFromTelegram = (fixtureId: number) =>
  request<{ deleted: number }>(`/api/telegram/${fixtureId}`, { method: "DELETE" });

export const fetchLeagues =() => request<League[]>("/api/leagues");

export const fetchLeagueTotals = () => request<LeagueTotal[]>("/api/league-totals");

export const fetchLeagueMatches = (leagueId: number, start: Date, end: Date) =>
  request<LastMatch[]>(`/api/last-matches?start=${toUnix(start)}&end=${toUnix(end)}&league_id=${leagueId}`);

export interface DataFile {
  id: number;
  name: string;
  content: string;
  rounds?: number;
}

export const fetchDataFile = (leagueId: number) => request<DataFile>(`/api/data-files/${leagueId}`);

export const saveDataFile = (leagueId: number, content: string) =>
  request<DataFile & { rounds: number }>(`/api/data-files/${leagueId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });

export type PublishSettings = { base_url: string; default_base_url: string; path: string };

export const fetchPublishSettings = () => request<PublishSettings>("/api/publish-settings");

export const savePublishSettings = (baseUrl: string) =>
  request<PublishSettings>("/api/publish-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ base_url: baseUrl }),
  });

export const fetchAnalysis = (fixtureId: number) => request<Analysis | null>(`/api/analysis/${fixtureId}`);

export const runAnalysis = (fixtureId: number) => request<Analysis>(`/api/analysis/${fixtureId}`, { method: "POST" });

export interface AnalysisRecord {
  bets: number;
  won: number;
  lost: number;
  staked_usd: number;
  profit_usd: number;
  roi_pct: number | null;
  skips: number;
  skipped_picks_that_lost: number;
  skipped_picks_that_won: number;
}

export const fetchAnalysisRecord = () => request<{ live: AnalysisRecord; backtest: AnalysisRecord }>("/api/analysis-record");
