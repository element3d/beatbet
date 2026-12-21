import { addDays, format, subHours } from "date-fns";
import { useEffect, useMemo, useState } from "react";
import { fetchHistory, fetchLastMatches } from "../api";
import type { FullPrediction, HistoryItem, LastMatch } from "../types";
import { FILTER_COLORS, HISTORY_START, PATTERNS, Slider, fits, oddsPct, signed, useSavedFilters, type FilterFields, type Filters, type SavedFilter } from "./History";

const POLL_MS = 60_000;
/** Upcoming bad predictions are shown this many days ahead. */
const UPCOMING_DAYS = 7;
/** Matches that kicked off this long ago are still looked at, so live (and paused) ones stay listed
 *  until they finish and move to the history. */
const STARTED_HOURS = 6;

type Priced = LastMatch & { prediction: FullPrediction & { odds: number; probability: number; code: string } };

const isPriced = (m: LastMatch): m is Priced => {
  const p = m.prediction;
  return !!p && !p.pending_rebuild && p.has_odds && p.odds != null && p.probability != null && !!p.code;
};

const fieldsOf = (m: Priced): FilterFields => ({
  strength: m.prediction.strength,
  default_pattern_pct: m.prediction.default_pattern_pct,
  probability: m.prediction.probability,
  odds: m.prediction.odds,
});

/** Fits none of the saved filters. */
const isBad = (i: FilterFields, saved: SavedFilter[]) => !saved.some((s) => fits(i, s.filters));

/** The colour key of a saved filter's default-pattern dot (green when it has none of its own). */
const colorOf = (s: SavedFilter) => s.color ?? "emerald";

/** Which saved filters the good list asks for: default-pattern filters by their dot colour, and the
 *  weaker pattern's (gold) filters as one group. */
interface Groups {
  colors: Set<string>;
  weaker: boolean;
}

/** The saved filters a prediction of this pattern must pass, in the chosen groups. */
const relevant = (strength: FilterFields["strength"], saved: SavedFilter[], g: Groups) =>
  saved.filter((s) => s.filters.patterns[strength] && (strength === "weaker" ? g.weaker : g.colors.has(colorOf(s))));

/** Fits every chosen saved filter that checks its pattern (and there is at least one). With forwardOnly
 *  (finished predictions) also kicked off after the last of those filters was saved: the choice of filters
 *  could not have looked at it, so it is an honest test of them. */
const isGood = (i: FilterFields & { kickoff?: number }, saved: SavedFilter[], g: Groups, forwardOnly = false) => {
  const list = relevant(i.strength, saved, g);
  if (!list.length || !list.every((s) => fits(i, s.filters))) return false;
  if (!forwardOnly || i.kickoff == null) return true;
  return i.kickoff >= Math.max(...list.map((s) => s.created_at ?? 0));
};

const FORWARD_KEY = "good.forwardOnly";

const GOOD_OFF_KEY = "good.offGroups";

const dotOf = (strength: string) => PATTERNS.find((p) => p.strength === strength)?.dot ?? "bg-zinc-500";
const units = (v: number) => `${signed(v)}u`;
const tone = (v: number) => (v > 0 ? "text-emerald-300" : v < 0 ? "text-rose-300" : "text-zinc-300");



const NO_FILTER: Filters = {
  patterns: { default: true, weaker: true },
  minDefaultPct: 0,
  maxDefaultPct: 100,
  minProbability: 0,
  maxProbability: 100,
  minBookmaker: 0,
  maxBookmaker: 100,
};

/** This page's own filter, on top of the bad list (not saved). Odds % looks at the odds of the pick
 *  shown, so the reverse pick's when reversed; a pick without odds passes only the full odds % range. */
const passesLocal = (i: FilterFields, shownOdds: number | null, f: Filters) =>
  shownOdds == null
    ? f.minBookmaker === 0 && f.maxBookmaker === 100 && fits({ ...i, odds: 1 }, { ...f, minBookmaker: 0, maxBookmaker: 100 })
    : fits({ ...i, odds: shownOdds }, f);

/** What a row shows and counts: the prediction's own pick, or with reverse its opposite one, which
 *  wins exactly when the original loses. odds is null when the opposite pick has no bookmaker odds. */
interface Shown {
  code: string;
  odds: number | null;
  result?: "won" | "lost";
}

const flip = (r: "won" | "lost") => (r === "won" ? "lost" : "won");

const shownOf = (i: HistoryItem, reverse: boolean): Shown =>
  reverse ? { code: i.reverse.code, odds: i.reverse.odds, result: flip(i.result) } : { code: i.code, odds: i.odds, result: i.result };

/** Flat 1u stake; picks without odds count in the hit rate but not in the profit. */
function summary(list: Shown[]) {
  const won = list.filter((i) => i.result === "won").length;
  const priced = list.filter((i): i is Shown & { odds: number } => i.odds != null);
  const profit = priced.reduce((sum, i) => sum + (i.result === "won" ? i.odds - 1 : -1), 0);
  return {
    count: list.length,
    won,
    lost: list.length - won,
    hit: list.length ? (won / list.length) * 100 : null,
    profit,
    unpriced: list.length - priced.length,
    roi: priced.length ? (profit / priced.length) * 100 : null,
    avgOdds: priced.length ? priced.reduce((s, i) => s + i.odds, 0) / priced.length : null,
    minOdds: priced.length ? Math.min(...priced.map((i) => i.odds)) : null,
    maxOdds: priced.length ? Math.max(...priced.map((i) => i.odds)) : null,
  };
}

/** Every prediction since HISTORY_START that fits none of the saved quick filters. */
export default function BadList() {
  return <PredictionList mode="bad" />;
}

/** Every prediction since HISTORY_START that fits all the chosen saved quick filters of its pattern. */
export function GoodList() {
  return <PredictionList mode="good" />;
}

function PredictionList({ mode }: { mode: "bad" | "good" }) {
  const good = mode === "good";
  const REVERSE_KEY = `${mode}.reverse`;
  const [saved] = useSavedFilters();
  // Groups switched off (so a colour first used later starts switched on)
  const [off, setOff] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(GOOD_OFF_KEY) ?? "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => localStorage.setItem(GOOD_OFF_KEY, JSON.stringify(off)), [off]);
  const toggleGroup = (key: string, on: boolean) => setOff((o) => (on ? o.filter((k) => k !== key) : [...o, key]));
  const groups = useMemo<Groups>(
    () => ({ colors: new Set(FILTER_COLORS.map((c) => c.key).filter((k) => !off.includes(k))), weaker: !off.includes("weaker") }),
    [off],
  );
  const [forwardOnly, setForwardOnly] = useState(() => localStorage.getItem(FORWARD_KEY) === "1");
  useEffect(() => localStorage.setItem(FORWARD_KEY, forwardOnly ? "1" : "0"), [forwardOnly]);
  const select = (i: FilterFields & { kickoff?: number }) => (good ? isGood(i, saved, groups, forwardOnly) : isBad(i, saved));
  // The groups the saved filters use, with how many filters each holds
  const groupList = [
    ...FILTER_COLORS.map((c) => ({ key: c.key, label: c.label, dot: c.dot, n: saved.filter((s) => s.filters.patterns.default && colorOf(s) === c.key).length })),
    { key: "weaker", label: "Weaker", dot: "bg-amber-400", n: saved.filter((s) => s.filters.patterns.weaker).length },
  ].filter((x) => x.n > 0);
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [upcoming, setUpcoming] = useState<Priced[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<Filters>(NO_FILTER);
  const setField = <K extends keyof Filters>(key: K, value: Filters[K]) => setLocal((f) => ({ ...f, [key]: value }));
  const [reverse, setReverse] = useState(() => localStorage.getItem(REVERSE_KEY) === "1");
  useEffect(() => localStorage.setItem(REVERSE_KEY, reverse ? "1" : "0"), [reverse]);

  useEffect(() => {
    const load = () => {
      const now = new Date();
      Promise.all([fetchHistory(HISTORY_START, now), fetchLastMatches(subHours(now, STARTED_HOURS), addDays(now, UPCOMING_DAYS))])
        .then(([history, next]) => {
          setItems(history);
          setUpcoming(next.filter((m) => m.phase !== "finished" && isPriced(m)) as Priced[]);
          setError(null);
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => setLoading(false));
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const allBad = useMemo(() => items.filter(select), [items, saved, groups, good, forwardOnly]);
  const bad = useMemo(
    () => allBad.filter((i) => passesLocal(i, shownOf(i, reverse).odds, local)).sort((a, b) => b.kickoff - a.kickoff),
    [allBad, reverse, local],
  );
  const badUpcoming = useMemo(
    () =>
      upcoming
        .filter((m) => select(fieldsOf(m)))
        .filter((m) => passesLocal(fieldsOf(m), reverse ? (m.prediction.reverse?.odds ?? null) : m.prediction.odds, local))
        .sort((a, b) => a.kickoff - b.kickoff),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [upcoming, saved, groups, good, reverse, local],
  );

  const b = summary(bad.map((i) => shownOf(i, reverse)));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
        <h2 className="text-lg font-semibold">{good ? "Good list" : "Bad list"}</h2>
        <p className="text-xs text-zinc-500">
          {good
            ? `Predictions since ${format(HISTORY_START, "d MMM yyyy")} that fit every chosen saved filter of their pattern`
            : `Predictions since ${format(HISTORY_START, "d MMM yyyy")} that fit none of the ${saved.length} saved filters`}
        </p>
        </div>
        <label
          title="Bet the opposite of every pick here (W1 ↔ X2, W2 ↔ 1X) at its own bookmaker odds: it wins exactly when the original loses"
          className={[
            "flex cursor-pointer select-none items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition",
            reverse ? "border-amber-400/50 bg-amber-400/10 text-amber-200" : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10",
          ].join(" ")}
        >
          <input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} className="accent-amber-400" />
          Reverse picks
        </label>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error}</div>
      )}
      {!loading && !saved.length && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          {good
            ? "No saved filters yet, so no prediction is on the good list. Save some on the history page."
            : "No saved filters yet, so every prediction is on the bad list. Save some on the history page."}
        </div>
      )}

      {good && groupList.length > 0 && (
        <div className="mb-4 rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4">
          <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Saved filters to fit{" "}
            <span className="font-normal normal-case tracking-normal text-zinc-500">
              (a default-pattern prediction must fit every filter of the checked colours, a weaker one every weaker filter)
            </span>
          </div>
          <label
            title="Count only predictions that kicked off after the last of their filters was saved. When you chose a filter you could see the older results, so they flatter it; these later ones are the honest test"
            className="mb-3 flex w-fit cursor-pointer items-center gap-2 text-sm text-zinc-200"
          >
            <input
              type="checkbox"
              checked={forwardOnly}
              onChange={(e) => setForwardOnly(e.target.checked)}
              className="h-4 w-4 accent-violet-400"
            />
            Forward only <span className="text-xs text-zinc-500">(results after the filters were saved: the honest test)</span>
          </label>
          <div className="flex flex-wrap gap-4">
            {groupList.map((g) => (
              <label key={g.key} className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={!off.includes(g.key)}
                  onChange={(e) => toggleGroup(g.key, e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
                <span className={`h-2.5 w-2.5 rounded-full ${g.dot}`} />
                {g.label}
                <span className="text-xs text-zinc-500 tabular">
                  ({g.n} filter{g.n === 1 ? "" : "s"})
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="mb-4 rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <span>
            Filters · within the {mode} list <span className="font-normal normal-case tracking-normal text-zinc-500">(not saved)</span>
          </span>
          <button
            onClick={() => setLocal(NO_FILTER)}
            className="cursor-pointer rounded-lg border border-white/10 px-2 py-0.5 font-medium normal-case tracking-normal text-zinc-300 hover:bg-white/10"
          >
            Reset
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="flex flex-wrap gap-4">
            {PATTERNS.map((p) => (
              <label key={p.strength} className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={local.patterns[p.strength]}
                  onChange={(e) => setField("patterns", { ...local.patterns, [p.strength]: e.target.checked })}
                  className="h-4 w-4 accent-emerald-500"
                />
                <span className={`h-2 w-2 rounded-full ${p.dot}`} />
                {p.label}
                <span className="text-xs text-zinc-500 tabular">
                  (
                  {
                    allBad.filter(
                      (i) =>
                        i.strength === p.strength &&
                        passesLocal(i, shownOf(i, reverse).odds, { ...local, patterns: { default: true, weaker: true } }),
                    ).length
                  }
                  )
                </span>
              </label>
            ))}
          </div>
          <div className="flex min-w-64 flex-1 flex-col gap-2">
            <Slider
              label="Default pattern ≥"
              title="How often the league's default pattern fits, over all finished rounds in its data file"
              value={local.minDefaultPct}
              onChange={(v) => setField("minDefaultPct", v)}
            />
            <Slider
              label="Default pattern ≤"
              title="How often the league's default pattern fits, as a whole % (74.9% → 74)"
              value={local.maxDefaultPct}
              onChange={(v) => setField("maxDefaultPct", v)}
            />
            <Slider
              label="Prediction prob. ≥"
              title="The original prediction's probability (also when reversed): (pattern % × coef + bookmaker %) / 2"
              value={local.minProbability}
              onChange={(v) => setField("minProbability", v)}
            />
            <Slider
              label="Prediction prob. ≤"
              title="The original prediction's probability, as a whole % (65.6% → 65)"
              value={local.maxProbability}
              onChange={(v) => setField("maxProbability", v)}
            />
            <Slider
              label="Odds % ≥"
              title="The shown pick's chance by its odds (the reverse pick's when reversed): 100 / odds, as a whole %"
              value={local.minBookmaker}
              onChange={(v) => setField("minBookmaker", v)}
            />
            <Slider
              label="Odds % ≤"
              title="The shown pick's chance by its odds (the reverse pick's when reversed): 100 / odds, as a whole %"
              value={local.maxBookmaker}
              onChange={(v) => setField("maxBookmaker", v)}
            />
          </div>
        </div>
      </div>

      <div className="mb-4">
        <SummaryCard
          title={`${good ? "Good · fits every chosen filter" : "Bad · fits no filter"}${good && forwardOnly ? " · forward only" : ""}${reverse ? " · reversed" : ""}`}
          accent={reverse ? "border-amber-400/30 bg-amber-400/5" : good ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/30 bg-rose-500/5"}
          s={b}
          loading={loading}
        />
      </div>

      <div className="mb-4 rounded-2xl border border-sky-500/20 bg-sky-500/5 p-3">
        <div className="mb-2 flex items-baseline gap-2 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
          Next {UPCOMING_DAYS} days · {mode}, not finished
          <span className="font-normal normal-case tracking-normal text-zinc-500">
            {badUpcoming.length} of {upcoming.length} · not counted in the stats
          </span>
        </div>
        {badUpcoming.length ? (
          <Table>
            {badUpcoming.map((m) => {
              const p = m.prediction;
              const live = m.phase === "live";
              return (
                <Row
                  key={m.fixture_id}
                  date={format(m.kickoff * 1000, "EEE d MMM HH:mm")}
                  league={m.league}
                  round={m.round}
                  match={
                    <>
                      {m.home.name}{" "}
                      {live ? (
                        <span className="font-semibold">
                          {m.home.goals ?? 0}–{m.away.goals ?? 0}
                        </span>
                      ) : (
                        <span className="text-zinc-600">–</span>
                      )}{" "}
                      {m.away.name}
                    </>
                  }
                  strength={p.strength}
                  code={reverse ? (p.reverse?.code ?? "–") : p.code}
                  odds={reverse ? (p.reverse?.odds ?? null) : p.odds}
                  defaultPct={p.default_pattern_pct}
                  probability={p.probability}
                  last={
                    <span className={live ? "text-amber-300" : "text-zinc-400"}>
                      {live ? `Live${m.elapsed != null ? ` ${m.elapsed}'` : ""}` : "Upcoming"}
                    </span>
                  }
                />
              );
            })}
          </Table>
        ) : (
          <div className="text-xs text-zinc-500">{loading ? "Loading…" : `No upcoming prediction is on the ${mode} list.`}</div>
        )}
      </div>

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-white/5 bg-zinc-900/60" />
      ) : bad.length ? (
        <div className="rounded-2xl ring-1 ring-white/5">
          <Table finished>
            {bad.map((i) => {
              const v = shownOf(i, reverse);
              return (
              <Row
                key={i.fixture_id}
                date={format(i.kickoff * 1000, "d MMM HH:mm")}
                league={i.league}
                round={i.round}
                match={
                  <>
                    {i.home.name} <span className="font-semibold">{i.home.goals}–{i.away.goals}</span> {i.away.name}
                  </>
                }
                strength={i.strength}
                code={v.code}
                odds={v.odds}
                defaultPct={i.default_pattern_pct}
                probability={i.probability}
                last={
                  <span className={`font-semibold ${v.result === "won" ? "text-emerald-300" : "text-rose-300"}`}>
                    {v.result === "lost" ? units(-1) : v.odds == null ? "won · no odds" : units(v.odds - 1)}
                  </span>
                }
              />
              );
            })}
          </Table>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-white/10 py-16 text-center text-sm text-zinc-500">
          {good ? "No finished prediction fits every chosen saved filter." : "Every finished prediction fits at least one saved filter."}
        </div>
      )}
    </div>
  );
}

function SummaryCard({
  title,
  accent,
  s,
  loading,
}: {
  title: string;
  accent: string;
  s: ReturnType<typeof summary>;
  loading: boolean;
}) {
  const cells: [string, string, string?][] = [
    ["Predictions", String(s.count)],
    ["Won / lost", `${s.won} / ${s.lost}`],
    [
      "Hit rate",
      s.hit === null ? "–" : `${Math.round(s.hit)}%`,
      s.hit === null ? undefined : s.hit >= 80 ? "text-emerald-300" : s.hit >= 70 ? "text-amber-300" : "text-rose-300",
    ],
    ["Avg odds", s.avgOdds === null ? "–" : s.avgOdds.toFixed(2)],
    ["Odds min – max", s.minOdds === null || s.maxOdds === null ? "–" : `${s.minOdds.toFixed(2)} – ${s.maxOdds.toFixed(2)}`],
    [`Flat 1u profit${s.unpriced ? ` · ${s.unpriced} without odds` : ""}`, s.count ? units(s.profit) : "–", tone(s.profit)],
    ["ROI", s.roi === null ? "–" : `${signed(s.roi)}%`, tone(s.roi ?? 0)],
  ];
  return (
    <div className={`rounded-2xl border p-3 ${accent}`}>
      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">{title}</div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {cells.map(([label, value, color]) => (
          <div key={label} className="rounded-xl border border-white/10 bg-zinc-900/60 px-3 py-2">
            <div className={`text-lg font-semibold tabular ${color ?? "text-white"}`}>{loading ? "…" : value}</div>
            <div className="text-[11px] text-zinc-500">{label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Table({ children, finished }: { children: React.ReactNode; finished?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs tabular">
        <thead className="bg-black/30 text-[11px] text-zinc-500">
          <tr>
            <th className="px-3 py-2 text-left font-medium">{finished ? "Date" : "Kick-off"}</th>
            <th className="px-3 py-2 text-left font-medium">League</th>
            <th className="px-3 py-2 text-left font-medium">Match</th>
            <th className="px-3 py-2 text-left font-medium">Pick</th>
            <th className="px-2 py-2 text-right font-medium">Odds</th>
            <th className="px-2 py-2 text-right font-medium">Default %</th>
            <th className="px-2 py-2 text-right font-medium">Odds %</th>
            <th className="px-2 py-2 text-right font-medium">Prob.</th>
            <th className="px-3 py-2 text-right font-medium">{finished ? "Result" : "Status"}</th>
          </tr>
        </thead>
        <tbody className="bg-zinc-900/40">{children}</tbody>
      </table>
    </div>
  );
}

function Row(props: {
  date: string;
  league: { name: string; flag: string | null };
  round: number;
  match: React.ReactNode;
  strength: string;
  code: string;
  odds: number | null;
  defaultPct: number | null;
  probability: number;
  last: React.ReactNode;
}) {
  return (
    <tr className="border-t border-white/5">
      <td className="whitespace-nowrap px-3 py-2 text-zinc-400">{props.date}</td>
      <td className="px-3 py-2 text-zinc-400">
        <span className="flex items-center gap-1.5">
          {props.league.flag && <img src={props.league.flag} alt="" className="h-3 w-4 rounded-sm object-cover" />}
          <span className="truncate">{props.league.name}</span>
          <span className="text-zinc-600">r{props.round}</span>
        </span>
      </td>
      <td className="px-3 py-2 text-zinc-200">{props.match}</td>
      <td className="px-3 py-2">
        <span className="flex items-center gap-1.5">
          <span className={`h-1.5 w-1.5 rounded-full ${dotOf(props.strength)}`} />
          <span className="font-mono text-zinc-200">{props.code}</span>
        </span>
      </td>
      <td className="px-2 py-2 text-right text-zinc-300">{props.odds == null ? "–" : props.odds.toFixed(2)}</td>
      <td className="px-2 py-2 text-right text-zinc-300">{props.defaultPct === null ? "–" : `${props.defaultPct.toFixed(1)}%`}</td>
      <td className="px-2 py-2 text-right text-zinc-300">{props.odds == null ? "–" : `${oddsPct(props.odds).toFixed(1)}%`}</td>
      <td className="px-2 py-2 text-right text-zinc-300">{props.probability.toFixed(1)}%</td>
      <td className="px-3 py-2 text-right">{props.last}</td>
    </tr>
  );
}
