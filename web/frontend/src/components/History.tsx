import { format } from "date-fns";
import { useEffect, useMemo, useState } from "react";
import { fetchHistory } from "../api";
import { oddsBucket, oddsPct, whole } from "./findBest";
import TodayMatches from "./TodayMatches";
import FindBestWorker from "./findBest.worker?worker";

export { oddsPct };
import type { HistoryItem } from "../types";

/** Predictions are taken from this day on, up to now. */
export const HISTORY_START = new Date(2026, 9, 1);

export const PATTERNS = [
  { strength: "default", label: "Default", dot: "bg-emerald-400" },
  { strength: "weaker", label: "Weaker", dot: "bg-amber-400" },
] as const;

export type Strength = HistoryItem["strength"];

const dotOf = (strength: Strength) => PATTERNS.find((p) => p.strength === strength)?.dot ?? "bg-zinc-500";

const units = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}u`;
export const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}`;

export interface Filters {
  patterns: Record<Strength, boolean>;
  minDefaultPct: number;
  maxDefaultPct: number;
  minProbability: number;
  maxProbability: number;
  minBookmaker: number;
  maxBookmaker: number;
}

export interface SavedFilter {
  id: number;
  filters: Filters;
}

const SAVED_KEY = "history.savedFilters";

export const loadSaved = (): SavedFilter[] => {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "[]");
    // Filters saved before the ≤ sliders existed keep no upper limit
    return Array.isArray(list)
      ? list.map((s: SavedFilter) => ({ ...s, filters: { maxDefaultPct: 100, maxProbability: 100, ...(s.filters as Partial<Filters>) } as Filters }))
      : [];
  } catch {
    return [];
  }
};

/** The league's default pattern fit %, the prediction's probability and the odds' chance (100 / odds)
 *  are each between their min and max slider, compared as whole %. */
const passes = (i: FilterFields, f: Filters) =>
  (i.default_pattern_pct ?? 0) >= f.minDefaultPct &&
  whole(i.default_pattern_pct ?? 0) <= f.maxDefaultPct &&
  i.probability >= f.minProbability &&
  whole(i.probability) <= f.maxProbability &&
  oddsBucket(i.odds) >= f.minBookmaker &&
  oddsBucket(i.odds) <= f.maxBookmaker;

/** What a filter looks at: a finished prediction, or one still to be played. */
export type FilterFields = Pick<HistoryItem, "strength" | "default_pattern_pct" | "probability" | "odds">;

/** The prediction's pattern is checked and it passes every slider. */
export const fits = (i: FilterFields, f: Filters) => f.patterns[i.strength] && passes(i, f);

export const matching = (items: HistoryItem[], f: Filters) => items.filter((i) => fits(i, f));

/** Flat 1-unit stake on each prediction. */
export const profitOf = (list: HistoryItem[]) => list.reduce((sum, i) => sum + (i.result === "won" ? i.odds - 1 : -1), 0);

const sameFilters = (a: Filters, b: Filters) =>
  a.patterns.default === b.patterns.default &&
  a.patterns.weaker === b.patterns.weaker &&
  a.minDefaultPct === b.minDefaultPct &&
  a.maxDefaultPct === b.maxDefaultPct &&
  a.minProbability === b.minProbability &&
  a.maxProbability === b.maxProbability &&
  a.minBookmaker === b.minBookmaker &&
  a.maxBookmaker === b.maxBookmaker;

export const describe = (f: Filters) =>
  [
    PATTERNS.filter((p) => f.patterns[p.strength]).map((p) => p.label).join(" + ") || "No pattern",
    `Default ${f.minDefaultPct}–${f.maxDefaultPct}%`,
    `Prob. ${f.minProbability}–${f.maxProbability}%`,
    `Odds ${f.minBookmaker}–${f.maxBookmaker}%`,
  ].join(" · ");

/** Finished predictions since HISTORY_START, filtered by pattern, the league's default pattern %, the
 *  prediction's probability and the bookmaker's %. */
export default function History() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [patterns, setPatterns] = useState<Record<Strength, boolean>>({ default: true, weaker: true });
  const [minDefaultPct, setMinDefaultPct] = useState(0);
  const [maxDefaultPct, setMaxDefaultPct] = useState(100);
  const [minProbability, setMinProbability] = useState(0);
  const [maxProbability, setMaxProbability] = useState(100);
  const [minBookmaker, setMinBookmaker] = useState(0);
  const [maxBookmaker, setMaxBookmaker] = useState(100);
  const [saved, setSaved] = useState<SavedFilter[]>(loadSaved);

  const current: Filters = {
    patterns,
    minDefaultPct,
    maxDefaultPct,
    minProbability,
    maxProbability,
    minBookmaker,
    maxBookmaker,
  };

  useEffect(() => localStorage.setItem(SAVED_KEY, JSON.stringify(saved)), [saved]);

  const saveCurrent = () => {
    if (saved.some((s) => sameFilters(s.filters, current))) return;
    setSaved((list) => [...list, { id: Date.now(), filters: current }]);
  };

  const [minCount, setMinCount] = useState(10);
  const [bestState, setBestState] = useState<"idle" | "searching" | "none">("idle");

  const findBestFilter = () => {
    setBestState("searching");
    // The exhaustive search can take a while: run it in a worker so the page stays usable
    const worker = new FindBestWorker();
    worker.onmessage = (e: MessageEvent<Filters | null>) => {
      const best = e.data;
      if (best) apply(best);
      setBestState(best ? "idle" : "none");
      worker.terminate();
    };
    worker.onerror = () => {
      setBestState("idle");
      worker.terminate();
    };
    worker.postMessage({ items, patterns, minCount: Math.max(1, minCount) });
  };

  const apply = (f: Filters) => {
    setPatterns(f.patterns);
    setMinDefaultPct(f.minDefaultPct);
    setMaxDefaultPct(f.maxDefaultPct);
    setMinProbability(f.minProbability);
    setMaxProbability(f.maxProbability);
    setMinBookmaker(f.minBookmaker);
    setMaxBookmaker(f.maxBookmaker);
  };

  useEffect(() => {
    fetchHistory(HISTORY_START, new Date())
      .then((list) => setItems(list))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  const shown = useMemo(
    () => matching(items, current).sort((a, b) => b.kickoff - a.kickoff),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, patterns, minDefaultPct, maxDefaultPct, minProbability, maxProbability, minBookmaker, maxBookmaker],
  );

  const won = shown.filter((i) => i.result === "won").length;
  const lost = shown.length - won;
  const profit = profitOf(shown);
  const avgOdds = shown.length ? shown.reduce((sum, i) => sum + i.odds, 0) / shown.length : null;
  const wonList = shown.filter((i) => i.result === "won");
  const avgWonOdds = wonList.length ? wonList.reduce((sum, i) => sum + i.odds, 0) / wonList.length : null;
  const minOdds = shown.length ? Math.min(...shown.map((i) => i.odds)) : null;
  const maxOdds = shown.length ? Math.max(...shown.map((i) => i.odds)) : null;

  return (
    <div>
      <div className="mb-4 rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
        <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          Filters · finished predictions since {format(HISTORY_START, "d MMMM yyyy")}
        </div>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="flex flex-wrap gap-4">
            {PATTERNS.map((p) => (
              <label key={p.strength} className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={patterns[p.strength]}
                  onChange={(e) => setPatterns((s) => ({ ...s, [p.strength]: e.target.checked }))}
                  className="h-4 w-4 accent-emerald-500"
                />
                <span className={`h-2 w-2 rounded-full ${p.dot}`} />
                {p.label}
                <span className="text-xs text-zinc-500 tabular">
                  ({items.filter((i) => i.strength === p.strength && passes(i, current)).length})
                </span>
              </label>
            ))}
          </div>
          <div className="flex min-w-64 flex-1 flex-col gap-2">
            <Slider
              label="Default pattern ≥"
              title="How often the league's default pattern fits, over all finished rounds in its data file"
              value={minDefaultPct}
              onChange={setMinDefaultPct}
            />
            <Slider
              label="Default pattern ≤"
              title="How often the league's default pattern fits, as a whole % (74.9% → 74)"
              value={maxDefaultPct}
              onChange={setMaxDefaultPct}
            />
            <Slider
              label="Prediction prob. ≥"
              title="The prediction's probability: (pattern % × coef + bookmaker %) / 2"
              value={minProbability}
              onChange={setMinProbability}
            />
            <Slider
              label="Prediction prob. ≤"
              title="The prediction's probability, as a whole % (65.6% → 65)"
              value={maxProbability}
              onChange={setMaxProbability}
            />
            <Slider
              label="Odds % ≥"
              title="The pick's chance by its odds: 100 / odds, as a whole % (1.82 → 54.9% → 54)"
              value={minBookmaker}
              onChange={setMinBookmaker}
            />
            <Slider
              label="Odds % ≤"
              title="The pick's chance by its odds: 100 / odds, as a whole % (1.82 → 54.9% → 54)"
              value={maxBookmaker}
              onChange={setMaxBookmaker}
            />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-start gap-2 border-t border-white/5 pt-3">
          <button
            onClick={saveCurrent}
            disabled={saved.some((s) => sameFilters(s.filters, current))}
            title="Save these filter values as a quick filter"
            className="cursor-pointer rounded-lg bg-indigo-500 px-3 py-1 text-sm font-semibold text-white shadow-lg shadow-indigo-500/30 transition hover:bg-indigo-400 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save
          </button>
          <span className="flex items-center overflow-hidden rounded-lg border border-white/10 bg-zinc-800/60">
            <button
              onClick={findBestFilter}
              disabled={loading || bestState === "searching"}
              title="Set the sliders to the highest-profit filter for the checked patterns, keeping at least the given number of predictions"
              className="cursor-pointer bg-emerald-600 px-3 py-1 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-wait disabled:opacity-60"
            >
              {bestState === "searching" ? "Searching…" : "Find best"}
            </button>
            <label className="flex items-center gap-1 px-2 text-xs text-zinc-400" title="Minimum number of predictions the filter must keep">
              min
              <input
                type="number"
                min={1}
                step={1}
                value={minCount}
                onChange={(e) => {
                  setMinCount(Math.max(1, Math.floor(Number(e.target.value) || 1)));
                  setBestState("idle");
                }}
                className="w-12 bg-transparent py-1 text-right font-mono tabular text-sm text-white focus:outline-none"
              />
            </label>
          </span>
          {bestState === "none" && (
            <span className="text-xs text-rose-300">No filter keeps {minCount} predictions of the checked patterns</span>
          )}
          {saved.map((s) => {
            const list = matching(items, s.filters);
            const p = profitOf(list);
            const active = sameFilters(s.filters, current);
            return (
              <span key={s.id} className="flex flex-col items-center gap-1">
              <span
                className={[
                  "flex items-center overflow-hidden rounded-full border text-sm font-semibold tabular transition",
                  active ? "border-white/40 bg-white/10" : "border-white/10 bg-zinc-800/60 hover:border-white/25",
                  p > 0 ? "text-emerald-300" : p < 0 ? "text-rose-300" : "text-zinc-300",
                ].join(" ")}
              >
                <button
                  onClick={() => apply(s.filters)}
                  title={`${describe(s.filters)}\n${list.length} predictions`}
                  className="cursor-pointer py-1 pl-3 pr-1.5"
                >
                  {loading ? "…" : signed(p)}
                </button>
                <button
                  onClick={() => setSaved((all) => all.filter((x) => x.id !== s.id))}
                  title="Delete this quick filter"
                  className="cursor-pointer py-1 pl-1 pr-2.5 text-zinc-500 hover:text-white"
                >
                  ×
                </button>
              </span>
              <span className="flex h-2 gap-1" title={PATTERNS.filter((p) => s.filters.patterns[p.strength]).map((p) => p.label).join(" + ")}>
                {PATTERNS.filter((p) => s.filters.patterns[p.strength]).map((p) => (
                  <span key={p.strength} className={`h-2 w-2 rounded-full ${p.dot}`} />
                ))}
              </span>
              </span>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error}</div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
        <Stat label="Predictions" value={String(shown.length)} />
        <Stat label="Won" value={String(won)} tone="text-emerald-300" />
        <Stat label="Lost" value={String(lost)} tone="text-rose-300" />
        <Stat
          label="Hit rate"
          value={shown.length ? `${Math.round((won / shown.length) * 100)}%` : "–"}
          tone={
            !shown.length
              ? undefined
              : (won / shown.length) * 100 >= 80
                ? "text-emerald-300"
                : (won / shown.length) * 100 >= 70
                  ? "text-amber-300"
                  : "text-rose-300"
          }
        />
        <Stat
          label="Odds min – max"
          value={minOdds !== null && maxOdds !== null ? `${minOdds.toFixed(2)} – ${maxOdds.toFixed(2)}` : "–"}
        />
        <Stat
          label={`Flat 1u profit${avgOdds ? ` · avg odds ${avgOdds.toFixed(2)}` : ""}${avgWonOdds ? ` · avg won ${avgWonOdds.toFixed(2)}` : ""}`}
          value={shown.length ? units(profit) : "–"}
          tone={profit > 0 ? "text-emerald-300" : profit < 0 ? "text-rose-300" : undefined}
        />
      </div>

      <TodayMatches filters={current} />

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-white/5 bg-zinc-900/60" />
      ) : shown.length ? (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-white/5">
          <table className="w-full text-xs tabular">
            <thead className="bg-black/30 text-[11px] text-zinc-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Date</th>
                <th className="px-3 py-2 text-left font-medium">League</th>
                <th className="px-3 py-2 text-left font-medium">Match</th>
                <th className="px-3 py-2 text-left font-medium">Pick</th>
                <th className="px-2 py-2 text-right font-medium">Odds</th>
                <th className="px-2 py-2 text-right font-medium" title="How often the league's default pattern fits, over all finished rounds in its data file">Default %</th>
                <th className="px-2 py-2 text-right font-medium" title="The pick's chance by its odds: 100 / odds (what the Odds % sliders filter on)">Odds %</th>
                <th className="px-2 py-2 text-right font-medium">Prob.</th>
                <th className="px-3 py-2 text-right font-medium">Result</th>
              </tr>
            </thead>
            <tbody className="bg-zinc-900/40">
              {shown.map((i) => (
                <tr key={i.fixture_id} className="border-t border-white/5">
                  <td className="whitespace-nowrap px-3 py-2 text-zinc-400">{format(i.kickoff * 1000, "d MMM HH:mm")}</td>
                  <td className="px-3 py-2 text-zinc-400">
                    <span className="flex items-center gap-1.5">
                      {i.league.flag && <img src={i.league.flag} alt="" className="h-3 w-4 rounded-sm object-cover" />}
                      <span className="truncate">{i.league.name}</span>
                      <span className="text-zinc-600">r{i.round}</span>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-zinc-200">
                    {i.home.name} <span className="font-semibold">{i.home.goals}–{i.away.goals}</span> {i.away.name}
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-1.5" title={`${i.label} · pattern ${i.pattern}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${dotOf(i.strength)}`} />
                      <span className="font-mono text-zinc-200">{i.code}</span>
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right text-zinc-300">{i.odds.toFixed(2)}</td>
                  <td className="px-2 py-2 text-right text-zinc-300">
                    {i.default_pattern_pct === null ? "–" : `${i.default_pattern_pct.toFixed(1)}%`}
                  </td>
                  <td className="px-2 py-2 text-right text-zinc-300">
                    {`${oddsPct(i.odds).toFixed(1)}%`}
                  </td>
                  <td className="px-2 py-2 text-right text-zinc-300">{i.probability.toFixed(1)}%</td>
                  <td
                    className={`px-3 py-2 text-right font-semibold ${i.result === "won" ? "text-emerald-300" : "text-rose-300"}`}
                  >
                    {i.result === "won" ? units(i.odds - 1) : units(-1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-white/10 py-16 text-center text-sm text-zinc-500">
          No finished predictions match these filters.
        </div>
      )}
    </div>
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

function Slider({
  label,
  title,
  value,
  onChange,
}: {
  label: string;
  title: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex items-center gap-3 text-sm text-zinc-200">
      <span className="w-36 shrink-0" title={title}>
        {label}
      </span>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-emerald-500"
      />
      <span className="w-10 shrink-0 text-right font-semibold tabular">{value}%</span>
    </label>
  );
}
