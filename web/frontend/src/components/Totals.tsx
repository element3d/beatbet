import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { fetchLeagueTotals } from "../api";
import type { LeagueTotal, RoundTotals } from "../types";

/** One table row: a league with the totals of the chosen rounds. */
type Row = RoundTotals & { id: number; name: string };

type SortKey = "name" | "rounds" | "wins" | "losses" | "winPct" | "losePct" | "diff" | "diffPct";

const COLUMNS: { key: SortKey; label: string; numeric: boolean }[] = [
  { key: "name", label: "League", numeric: false },
  { key: "rounds", label: "Rounds", numeric: true },
  { key: "wins", label: "Win sum", numeric: true },
  { key: "losses", label: "Lose sum", numeric: true },
  { key: "winPct", label: "Win %", numeric: true },
  { key: "losePct", label: "Lose %", numeric: true },
  { key: "diff", label: "Win − Lose", numeric: true },
  { key: "diffPct", label: "Diff %", numeric: true },
];

const pct = (part: number, wins: number, losses: number) => (wins + losses ? (part / (wins + losses)) * 100 : 0);

const value = (t: Row, key: SortKey) =>
  key === "diff"
    ? t.wins - t.losses
    : key === "winPct"
      ? pct(t.wins, t.wins, t.losses)
      : key === "losePct"
        ? pct(t.losses, t.wins, t.losses)
        : key === "diffPct"
          ? pct(t.wins - t.losses, t.wins, t.losses)
          : t[key];

const signedPct = (wins: number, losses: number) => {
  const v = pct(wins - losses, wins, losses);
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
};

const tone = (v: number) => (v > 0 ? "text-emerald-300" : v < 0 ? "text-rose-300" : "text-zinc-400");

/** Every league's data file summed: favourite wins and favourite not wins over all its rounds. */
export default function Totals() {
  const [totals, setTotals] = useState<LeagueTotal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const [includeIncomplete, setIncludeIncomplete] = useState(true);

  useEffect(() => {
    fetchLeagueTotals()
      .then(setTotals)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all: Row[] = totals.map((t) => ({ id: t.id, name: t.name, ...(includeIncomplete ? t.all : t.complete) }));
    const list = q ? all.filter((t) => t.name.toLowerCase().includes(q) || String(t.id) === q) : all;
    const dir = sort.desc ? -1 : 1;
    return [...list].sort((a, b) => {
      const va = value(a, sort.key);
      const vb = value(b, sort.key);
      const cmp = typeof va === "string" ? va.localeCompare(vb as string) : va - (vb as number);
      return cmp * dir || a.name.localeCompare(b.name);
    });
  }, [totals, query, sort, includeIncomplete]);

  const sum = useMemo(
    () => rows.reduce((s, t) => ({ rounds: s.rounds + t.rounds, wins: s.wins + t.wins, losses: s.losses + t.losses }), { rounds: 0, wins: 0, losses: 0 }),
    [rows],
  );

  const onSort = (key: SortKey, numeric: boolean) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: numeric }));

  if (error) {
    return <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error}</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">League totals</h2>
          <p className="text-xs text-zinc-500">Sum of favourite wins and not wins over every round of each league's data file</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <label className="flex cursor-pointer select-none items-center gap-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={includeIncomplete}
            onChange={(e) => setIncludeIncomplete(e.target.checked)}
            className="h-4 w-4 accent-emerald-500"
          />
          Include incomplete rounds
        </label>
        <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm">
          <Search size={14} className="text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search league"
            className="w-48 bg-transparent outline-none placeholder:text-zinc-600"
          />
        </label>
        </div>
      </div>

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-white/5 bg-zinc-900/60" />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10 bg-zinc-900/60">
          <table className="w-full text-sm">
            <thead className="border-b border-white/10 text-xs text-zinc-500">
              <tr>
                {COLUMNS.map((c) => (
                  <th key={c.key} className={`px-4 py-3 font-medium ${c.numeric ? "text-right" : "text-left"}`}>
                    <button
                      onClick={() => onSort(c.key, c.numeric)}
                      className={`inline-flex items-center gap-1 transition hover:text-white ${sort.key === c.key ? "text-white" : ""}`}
                    >
                      {c.label}
                      {sort.key === c.key && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {rows.map((t) => {
                const diff = t.wins - t.losses;
                return (
                  <tr key={t.id} className="hover:bg-white/5">
                    <td className="px-4 py-2.5">
                      <span className="text-zinc-200">{t.name}</span>
                      <span className="ml-2 text-xs text-zinc-600">#{t.id}</span>
                    </td>
                    <td className="tabular px-4 py-2.5 text-right text-zinc-400">{t.rounds}</td>
                    <td className="tabular px-4 py-2.5 text-right text-emerald-300">{t.wins}</td>
                    <td className="tabular px-4 py-2.5 text-right text-rose-300">{t.losses}</td>
                    <td className="tabular px-4 py-2.5 text-right text-emerald-300">{pct(t.wins, t.wins, t.losses).toFixed(1)}%</td>
                    <td className="tabular px-4 py-2.5 text-right text-rose-300">{pct(t.losses, t.wins, t.losses).toFixed(1)}%</td>
                    <td className={`tabular px-4 py-2.5 text-right ${diff > 0 ? "text-emerald-300" : diff < 0 ? "text-rose-300" : "text-zinc-400"}`}>
                      {diff > 0 ? "+" : ""}
                      {diff}
                    </td>
                    <td className={`tabular px-4 py-2.5 text-right ${tone(diff)}`}>{signedPct(t.wins, t.losses)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t border-white/10 font-semibold">
              <tr>
                <td className="px-4 py-3 text-zinc-300">Total · {rows.length} leagues</td>
                <td className="tabular px-4 py-3 text-right text-zinc-400">{sum.rounds}</td>
                <td className="tabular px-4 py-3 text-right text-emerald-300">{sum.wins}</td>
                <td className="tabular px-4 py-3 text-right text-rose-300">{sum.losses}</td>
                <td className="tabular px-4 py-3 text-right text-emerald-300">{pct(sum.wins, sum.wins, sum.losses).toFixed(1)}%</td>
                <td className="tabular px-4 py-3 text-right text-rose-300">{pct(sum.losses, sum.wins, sum.losses).toFixed(1)}%</td>
                <td className="tabular px-4 py-3 text-right text-zinc-300">
                  {sum.wins - sum.losses > 0 ? "+" : ""}
                  {sum.wins - sum.losses}
                </td>
                <td className={`tabular px-4 py-3 text-right ${tone(sum.wins - sum.losses)}`}>{signedPct(sum.wins, sum.losses)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
