import type { HistoryItem } from "../types";
import { PATTERNS, signed } from "./History";

/** Odds bands [min, max) the tables split each pattern's settled predictions into. */
const BANDS: { label: string; min: number; max: number }[] = [
  { label: "under 1.60", min: 0, max: 1.6 },
  { label: "1.60–1.89", min: 1.6, max: 1.9 },
  { label: "1.90–2.49", min: 1.9, max: 2.5 },
  { label: "2.50+", min: 2.5, max: Infinity },
];

const tone = (v: number) => (v > 0 ? "text-emerald-300" : v < 0 ? "text-rose-300" : "text-zinc-300");

/** Won / hit rate / flat-stake profit of every settled prediction, per pattern and odds band.
 *  Ignores the sliders: it always shows the whole history. */
export default function OddsBands({ items, loading }: { items: HistoryItem[]; loading: boolean }) {
  return (
    <div className="mb-4 grid gap-3 lg:grid-cols-2">
      {PATTERNS.map((p) => {
        const list = items.filter((i) => i.strength === p.strength);
        const rows = [
          ...BANDS.map((b) => ({ label: b.label, list: list.filter((i) => i.odds >= b.min && i.odds < b.max), total: false })),
          { label: "All odds", list, total: true },
        ];
        return (
          <div key={p.strength} className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              <span className={`h-2 w-2 rounded-full ${p.dot}`} />
              {p.label} pattern by odds
            </div>
            <table className="w-full text-sm tabular">
              <thead>
                <tr className="text-left text-[11px] text-zinc-500">
                  <th className="py-1 font-medium">Odds</th>
                  <th className="py-1 text-right font-medium">Won</th>
                  <th className="py-1 text-right font-medium">Hit rate</th>
                  <th className="py-1 text-right font-medium">Profit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const won = r.list.filter((i) => i.result === "won").length;
                  const profit = r.list.reduce((s, i) => s + (i.result === "won" ? i.odds - 1 : -1), 0);
                  return (
                    <tr key={r.label} className={`border-t border-white/5 ${r.total ? "font-semibold" : ""}`}>
                      <td className="py-1.5 text-zinc-300">{r.label}</td>
                      <td className="py-1.5 text-right text-zinc-200">{loading ? "…" : `${won}/${r.list.length}`}</td>
                      <td className="py-1.5 text-right text-zinc-200">
                        {loading || !r.list.length ? "–" : `${Math.round((won / r.list.length) * 100)}%`}
                      </td>
                      <td className={`py-1.5 text-right ${loading ? "text-zinc-500" : tone(profit)}`}>
                        {loading ? "…" : `${signed(profit)}u`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
