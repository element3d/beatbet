import { addDays, format, isToday } from "date-fns";
import { Search, Trophy } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchHistory, fetchLeagueMatches, fetchLeagues } from "../api";
import { dayKey } from "../dates";
import type { FullPrediction, HistoryItem, LastMatch, League } from "../types";
import { HISTORY_START } from "./History";
import MatchCard from "./MatchCard";

/** Upcoming last matches are shown up to this many days ahead (the sync loads 10). */
const DAYS_AHEAD = 14;

const POLL_MS = 60_000;

/** Below this probability, or with a bookmaker's chance of at most MAX_LOW_BOOKMAKER_PCT, a prediction is
 *  left out unless "Include low" is ticked (the backend's low_probability). */
const MIN_PROBABILITY = 45;
const MAX_LOW_BOOKMAKER_PCT = 30;

type Sort = "profit" | "hit rate" | "name";

const hitRate = (r: LeagueResult) => r.won / r.count;

interface LeagueResult {
  count: number;
  won: number;
  profit: number;
}

const STRENGTH_DOT = { default: "bg-emerald-400", weaker: "bg-amber-400" } as const;

type Strength = keyof typeof STRENGTH_DOT;

const PATTERNS: { strength: Strength; label: string }[] = [
  { strength: "default", label: "Default" },
  { strength: "weaker", label: "Weaker" },
];

const units = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}u`;

const leagueOfHash = (): number | null => {
  const id = Number(window.location.hash.match(/^#\/leagues\/(\d+)/)?.[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
};

/** A finished match's prediction with odds and a result. */
const settled = (m: LastMatch): FullPrediction | null => {
  const p = m.prediction;
  if (m.phase !== "finished" || !p || p.pending_rebuild) return null;
  return p.has_odds && p.result && p.odds !== undefined ? p : null;
};

/** Every prediction of one league: upcoming and live ones as cards, finished ones as a table. */
export default function Leagues() {
  const [leagues, setLeagues] = useState<League[]>([]);
  const [leagueId, setLeagueId] = useState<number | null>(leagueOfHash);
  const [matches, setMatches] = useState<LastMatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [withLow, setWithLow] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sort, setSort] = useState<Sort>("profit");
  /** The patterns whose settled predictions count in the league results and the finished table. */
  const [patterns, setPatterns] = useState<Record<Strength, boolean>>({ default: true, weaker: true });

  useEffect(() => {
    fetchLeagues()
      .then(setLeagues)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    fetchHistory(HISTORY_START, new Date())
      .then(setHistory)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    const onHash = () => setLeagueId(leagueOfHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const load = useCallback(async () => {
    if (leagueId === null) return;
    try {
      setMatches(await fetchLeagueMatches(leagueId, HISTORY_START, addDays(new Date(), DAYS_AHEAD)));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [leagueId]);

  useEffect(() => {
    setMatches([]);
    if (leagueId === null) return;
    setLoading(true);
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [leagueId, load]);

  const league = leagues.find((l) => l.id === leagueId) ?? matches[0]?.league ?? null;

  /** Each league's settled predictions since HISTORY_START, flat 1-unit stake. */
  const results = useMemo(() => {
    const map = new Map<number, LeagueResult>();
    for (const i of history) {
      if (!patterns[i.strength]) continue;
      if (!withLow && (i.probability < MIN_PROBABILITY || (i.bookmaker_probability ?? 0) <= MAX_LOW_BOOKMAKER_PCT)) continue;
      const r = map.get(i.league.id) ?? { count: 0, won: 0, profit: 0 };
      r.count += 1;
      if (i.result === "won") r.won += 1;
      r.profit += i.result === "won" ? i.odds - 1 : -1;
      map.set(i.league.id, r);
    }
    return map;
  }, [history, withLow, patterns]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? leagues.filter((l) => `${l.country ?? ""} ${l.name}`.toLowerCase().includes(q)) : [...leagues];
    if (sort !== "name") {
      // Best first (ties: more settled predictions, then profit); leagues without settled predictions last, by name
      list.sort((a, b) => {
        const ra = results.get(a.id);
        const rb = results.get(b.id);
        if (ra && rb) {
          if (sort === "profit") return rb.profit - ra.profit;
          return hitRate(rb) - hitRate(ra) || rb.count - ra.count || rb.profit - ra.profit;
        }
        if (ra || rb) return ra ? -1 : 1;
        return 0;
      });
    }
    return list;
  }, [leagues, query, sort, results]);

  const upcoming = useMemo(
    () => matches.filter((m) => m.phase !== "finished").sort((a, b) => a.kickoff - b.kickoff),
    [matches],
  );

  const upcomingByDay = useMemo(() => {
    const days: { day: Date; matches: LastMatch[] }[] = [];
    for (const m of upcoming) {
      const day = new Date(m.kickoff * 1000);
      const last = days[days.length - 1];
      if (last && dayKey(last.day) === dayKey(day)) last.matches.push(m);
      else days.push({ day, matches: [m] });
    }
    return days;
  }, [upcoming]);

  const finished = useMemo(
    () =>
      matches
        .flatMap((m) => {
          const p = settled(m);
          return p && patterns[p.strength] && (withLow || !p.low_probability) ? [{ match: m, p }] : [];
        })
        .sort((a, b) => b.match.kickoff - a.match.kickoff),
    [matches, withLow, patterns],
  );
  const lowCount = useMemo(
    () =>
      matches.filter((m) => {
        const p = settled(m);
        return p?.low_probability && patterns[p.strength];
      }).length,
    [matches, patterns],
  );

  const won = finished.filter((f) => f.p.result === "won").length;
  const lost = finished.length - won;
  const profit = finished.reduce((sum, f) => sum + (f.p.result === "won" ? f.p.odds! - 1 : -1), 0);
  const avgOdds = finished.length ? finished.reduce((sum, f) => sum + f.p.odds!, 0) / finished.length : null;
  const wonList = finished.filter((f) => f.p.result === "won");
  const avgWonOdds = wonList.length ? wonList.reduce((sum, f) => sum + f.p.odds!, 0) / wonList.length : null;

  const select = (id: number) => {
    window.location.hash = `#/leagues/${id}`;
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
      <aside className="lg:sticky lg:top-6 lg:self-start">
        <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-3">
          <label className="mb-2 flex items-center gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2">
            <Search size={14} className="text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${leagues.length} leagues`}
              className="w-full bg-transparent text-sm text-zinc-200 outline-none placeholder:text-zinc-600"
            />
          </label>
          <div className="mb-2 flex items-center justify-between gap-2 px-1 text-[11px] text-zinc-500">
            <span>Sort by</span>
            <div className="flex rounded-lg border border-white/10 bg-white/5 p-0.5">
              {(["profit", "hit rate", "name"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setSort(s)}
                  className={[
                    "rounded-md px-2.5 py-1 font-medium capitalize transition",
                    sort === s ? "bg-white/10 text-white" : "text-zinc-400 hover:text-white",
                  ].join(" ")}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div
            className="mb-2 flex items-center justify-between gap-2 px-1 text-[11px] text-zinc-500"
            title="Which patterns' predictions count in the league results and the finished table"
          >
            <span>Patterns</span>
            <div className="flex gap-3">
              {PATTERNS.map((p) => (
                <label key={p.strength} className="flex cursor-pointer items-center gap-1.5 text-zinc-300">
                  <input
                    type="checkbox"
                    checked={patterns[p.strength]}
                    onChange={(e) => setPatterns((s) => ({ ...s, [p.strength]: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  <span className={`h-1.5 w-1.5 rounded-full ${STRENGTH_DOT[p.strength]}`} />
                  {p.label}
                </label>
              ))}
            </div>
          </div>
          <ul className="max-h-[60vh] space-y-0.5 overflow-y-auto pr-1 lg:max-h-[calc(100vh-12rem)]">
            {filtered.map((l) => (
              <li key={l.id}>
                <button
                  onClick={() => select(l.id)}
                  className={[
                    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition",
                    l.id === leagueId ? "bg-white/10 text-white" : "text-zinc-400 hover:bg-white/5 hover:text-white",
                  ].join(" ")}
                >
                  {l.flag ? (
                    <img src={l.flag} alt="" className="h-3 w-4 shrink-0 rounded-sm object-cover" />
                  ) : (
                    <span className="h-3 w-4 shrink-0 rounded-sm bg-white/10" />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {l.country && <span className="text-zinc-500">{l.country} · </span>}
                    {l.name}
                  </span>
                  <ResultBadge result={results.get(l.id)} sort={sort} />
                </button>
              </li>
            ))}
            {!filtered.length && <li className="px-2.5 py-4 text-center text-xs text-zinc-500">No league found</li>}
          </ul>
        </div>
      </aside>

      <main>
        {error && (
          <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error}</div>
        )}

        {leagueId === null ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 py-20 text-center">
            <Trophy className="mb-3 text-zinc-600" size={32} />
            <p className="font-medium text-zinc-300">Pick a league</p>
            <p className="mt-1 text-sm text-zinc-500">Its predictions since {format(HISTORY_START, "d MMMM")} and the upcoming ones show here.</p>
          </div>
        ) : (
          <>
            <div className="mb-4 flex items-center gap-3">
              {league?.logo && <img src={league.logo} alt="" className="h-9 w-9 object-contain" />}
              <div>
                <h2 className="text-lg font-semibold tracking-tight">{league?.name ?? `League ${leagueId}`}</h2>
                <p className="text-xs text-zinc-500">
                  {league?.country ? `${league.country} · ` : ""}
                  {upcoming.length} upcoming · {finished.length} settled since {format(HISTORY_START, "d MMM yyyy")}
                </p>
              </div>
            </div>

            <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat label="Settled" value={String(finished.length)} />
              <Stat label="Won" value={String(won)} tone="text-emerald-300" />
              <Stat label="Lost" value={String(lost)} tone="text-rose-300" />
              <Stat label="Hit rate" value={finished.length ? `${Math.round((won / finished.length) * 100)}%` : "–"} />
              <Stat
                label={`Flat 1u profit${avgOdds ? ` · avg odds ${avgOdds.toFixed(2)}` : ""}${avgWonOdds ? ` · avg won ${avgWonOdds.toFixed(2)}` : ""}`}
                value={finished.length ? units(profit) : "–"}
                tone={profit > 0 ? "text-emerald-300" : profit < 0 ? "text-rose-300" : undefined}
              />
            </div>

            {loading ? (
              <div className="space-y-3">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-32 animate-pulse rounded-2xl border border-white/5 bg-zinc-900/60" />
                ))}
              </div>
            ) : (
              <>
                <SectionTitle>Upcoming & live</SectionTitle>
                {upcomingByDay.length ? (
                  <div className="mb-8 space-y-5">
                    {upcomingByDay.map(({ day, matches: dayMatches }) => (
                      <div key={dayKey(day)}>
                        <div className="mb-2 text-xs font-medium text-zinc-400">
                          {isToday(day) ? "Today · " : ""}
                          {format(day, "EEEE, d MMMM")}
                        </div>
                        <div className="space-y-3">
                          {dayMatches.map((m) => <MatchCard key={m.fixture_id} match={m} onChanged={load} />)}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <Empty>No single last matches in the next {DAYS_AHEAD} days.</Empty>
                )}

                <div className="mb-2 flex items-center justify-between gap-3">
                  <SectionTitle>Finished</SectionTitle>
                  {lowCount > 0 && (
                    <label className="mb-2 flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
                      <input
                        type="checkbox"
                        checked={withLow}
                        onChange={(e) => setWithLow(e.target.checked)}
                        className="h-3.5 w-3.5 accent-emerald-500"
                      />
                      Include below 45% or bookmaker ≤ 30% ({lowCount})
                    </label>
                  )}
                </div>
                {finished.length ? (
                  <div className="overflow-x-auto rounded-2xl ring-1 ring-white/5">
                    <table className="w-full text-xs tabular">
                      <thead className="bg-black/30 text-[11px] text-zinc-500">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium">Date</th>
                          <th className="px-2 py-2 text-left font-medium">Rd</th>
                          <th className="px-3 py-2 text-left font-medium">Match</th>
                          <th className="px-3 py-2 text-left font-medium">Pick</th>
                          <th className="px-2 py-2 text-right font-medium">Odds</th>
                          <th className="px-2 py-2 text-right font-medium">Prob.</th>
                          <th className="px-3 py-2 text-right font-medium">Result</th>
                        </tr>
                      </thead>
                      <tbody className="bg-zinc-900/40">
                        {finished.map(({ match: m, p }) => (
                          <tr key={m.fixture_id} className={`border-t border-white/5 ${p.low_probability ? "opacity-50" : ""}`}>
                            <td className="whitespace-nowrap px-3 py-2 text-zinc-400">{format(m.kickoff * 1000, "d MMM HH:mm")}</td>
                            <td className="px-2 py-2 text-zinc-500">{m.round}</td>
                            <td className="px-3 py-2 text-zinc-200">
                              {m.home.name} <span className="font-semibold">{m.home.goals}–{m.away.goals}</span> {m.away.name}
                            </td>
                            <td className="px-3 py-2">
                              <span className="flex items-center gap-1.5" title={`${p.label} · pattern ${p.pattern.text}`}>
                                <span className={`h-1.5 w-1.5 rounded-full ${STRENGTH_DOT[p.strength]}`} />
                                <span className="font-mono text-zinc-200">{p.code}</span>
                              </span>
                            </td>
                            <td className="px-2 py-2 text-right text-zinc-300">{p.odds!.toFixed(2)}</td>
                            <td className="px-2 py-2 text-right text-zinc-300">
                              {p.probability === undefined ? "–" : `${p.probability.toFixed(1)}%`}
                            </td>
                            <td className={`px-3 py-2 text-right font-semibold ${p.result === "won" ? "text-emerald-300" : "text-rose-300"}`}>
                              {p.result === "won" ? units(p.odds! - 1) : units(-1)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty>No settled predictions since {format(HISTORY_START, "d MMMM yyyy")}.</Empty>
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

/** The league's hit rate when sorting by it, else its profit. */
function ResultBadge({ result, sort }: { result: LeagueResult | undefined; sort: Sort }) {
  if (!result) return <span className="shrink-0 text-[11px] text-zinc-600 tabular">–</span>;
  const tone = result.profit > 0 ? "text-emerald-300" : result.profit < 0 ? "text-rose-300" : "text-zinc-400";
  return (
    <span
      className={`shrink-0 text-[11px] font-semibold tabular ${tone}`}
      title={`${result.won}/${result.count} won · ${units(result.profit)}`}
    >
      {sort === "hit rate" ? `${Math.round(hitRate(result) * 100)}% · ${result.count}` : units(result.profit)}
    </span>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{children}</h3>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-8 rounded-2xl border border-dashed border-white/10 py-10 text-center text-sm text-zinc-500">{children}</div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/60 px-3 py-2.5">
      <div className={`text-xl font-semibold tabular ${tone ?? "text-white"}`}>{value}</div>
      <div className="text-[11px] text-zinc-500">{label}</div>
    </div>
  );
}
