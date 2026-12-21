import { addDays, endOfDay, format, isToday, startOfDay } from "date-fns";
import { useEffect, useState } from "react";
import { fetchLastMatches } from "../api";
import type { FullPrediction, LastMatch } from "../types";
import { fits, oddsPct, PATTERNS, type Filters } from "./History";

/** Re-read today's matches this often, for live scores and newly fetched odds. */
const REFRESH_MS = 2 * 60 * 1000;

type Priced = LastMatch & { prediction: FullPrediction & { odds: number; probability: number; code: string } };

/** A prediction the filters can judge: built, with odds and a probability. */
const isPriced = (m: LastMatch): m is Priced => {
  const p = m.prediction;
  return !!p && !p.pending_rebuild && p.has_odds && p.odds != null && p.probability != null && !!p.code;
};

/** Today's and tomorrow's last matches not finished yet (upcoming or live) whose prediction passes the filters.
 *  Finished ones are already in the history below. */
export default function TodayMatches({ filters }: { filters: Filters }) {
  const [matches, setMatches] = useState<Priced[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const now = new Date();
      fetchLastMatches(startOfDay(now), endOfDay(addDays(now, 1)))
        .then((list) => {
          if (cancelled) return;
          setMatches(list.filter((m) => m.phase !== "finished" && isPriced(m)) as Priced[]);
          setError(null);
        })
        .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (matches === null && !error) return null;

  const shown = (matches ?? [])
    .filter((m) =>
      fits(
        {
          strength: m.prediction.strength,
          default_pattern_pct: m.prediction.default_pattern_pct,
          probability: m.prediction.probability,
          odds: m.prediction.odds,
        },
        filters,
      ),
    )
    .sort((a, b) => a.kickoff - b.kickoff);

  return (
    <div className="mb-4 rounded-2xl border border-sky-500/20 bg-sky-500/5 p-3">
      <div className="mb-2 flex items-baseline gap-2 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
        Today &amp; tomorrow · not finished, inside the filters
        <span className="font-normal normal-case tracking-normal text-zinc-500">
          {shown.length} of {matches?.length ?? 0} · not counted in the stats
        </span>
      </div>
      {error && <div className="text-xs text-rose-300">{error}</div>}
      {shown.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular">
            <thead className="text-[11px] text-zinc-500">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Kick-off</th>
                <th className="px-3 py-1.5 text-left font-medium">League</th>
                <th className="px-3 py-1.5 text-left font-medium">Match</th>
                <th className="px-3 py-1.5 text-left font-medium">Pick</th>
                <th className="px-2 py-1.5 text-right font-medium">Odds</th>
                <th className="px-2 py-1.5 text-right font-medium">Default %</th>
                <th className="px-2 py-1.5 text-right font-medium">Odds %</th>
                <th className="px-2 py-1.5 text-right font-medium">Prob.</th>
                <th className="px-3 py-1.5 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => {
                const p = m.prediction;
                const live = m.phase === "live";
                return (
                  <tr key={m.fixture_id} className="border-t border-white/5">
                    <td className="whitespace-nowrap px-3 py-1.5 text-zinc-400">{isToday(m.kickoff * 1000) ? "Today" : "Tomorrow"} · {format(m.kickoff * 1000, "HH:mm")}</td>
                    <td className="px-3 py-1.5 text-zinc-400">
                      <span className="flex items-center gap-1.5">
                        {m.league.flag && <img src={m.league.flag} alt="" className="h-3 w-4 rounded-sm object-cover" />}
                        <span className="truncate">{m.league.name}</span>
                        <span className="text-zinc-600">r{m.round}</span>
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-zinc-200">
                      {m.home.name}{" "}
                      {live ? (
                        <span className="font-semibold">
                          {m.home.goals ?? 0}–{m.away.goals ?? 0}
                        </span>
                      ) : (
                        <span className="text-zinc-600">–</span>
                      )}{" "}
                      {m.away.name}
                    </td>
                    <td className="px-3 py-1.5">
                      <span className="flex items-center gap-1.5" title={`${p.label ?? ""} · pattern ${p.pattern.text}`}>
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${PATTERNS.find((x) => x.strength === p.strength)?.dot ?? "bg-zinc-500"}`}
                        />
                        <span className="font-mono text-zinc-200">{p.code}</span>
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right text-zinc-300">{p.odds.toFixed(2)}</td>
                    <td className="px-2 py-1.5 text-right text-zinc-300">
                      {p.default_pattern_pct === null ? "–" : `${p.default_pattern_pct.toFixed(1)}%`}
                    </td>
                    <td className="px-2 py-1.5 text-right text-zinc-300">{oddsPct(p.odds).toFixed(1)}%</td>
                    <td className="px-2 py-1.5 text-right text-zinc-300">{p.probability.toFixed(1)}%</td>
                    <td className={`px-3 py-1.5 text-right font-semibold ${live ? "text-amber-300" : "text-zinc-400"}`}>
                      {live ? `Live${m.elapsed != null ? ` ${m.elapsed}'` : ""}` : "Upcoming"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        !error && <div className="text-xs text-zinc-500">No match of today or tomorrow still to play fits these filters.</div>
      )}
    </div>
  );
}
