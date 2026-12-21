import { useEffect, useState } from "react";
import { fetchHistory } from "../api";
import type { HistoryItem } from "../types";
import {
  HISTORY_START,
  PATTERNS,
  describe,
  fits,
  matching,
  profitOf,
  savedDot,
  signed,
  type FilterFields,
  type SavedFilter,
  useSavedFilters,
} from "./History";

// One history request per page load, shared by every match card
let historyPromise: Promise<HistoryItem[]> | null = null;
const loadHistory = () => {
  if (!historyPromise) {
    historyPromise = fetchHistory(HISTORY_START, new Date()).catch((e) => {
      historyPromise = null;
      throw e;
    });
  }
  return historyPromise;
};

function useHistoryItems() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  useEffect(() => {
    let alive = true;
    loadHistory()
      .then((list) => alive && setItems(list))
      .catch(() => alive && setItems(null));
    return () => {
      alive = false;
    };
  }, []);
  return items;
}

/** The history page's saved quick filters of the prediction's pattern, split into those this prediction passes and those it doesn't. */
export default function SavedFilters({ prediction }: { prediction: FilterFields }) {
  const [allSaved] = useSavedFilters();
  const items = useHistoryItems();
  // Only the filters that check this prediction's pattern
  const saved = allSaved.filter((s) => s.filters.patterns[prediction.strength]);

  if (!saved.length) {
    return (
      <div className="mt-2.5 rounded-lg border border-white/5 bg-black/20 px-2.5 py-2 text-[11px] text-zinc-500">
        {allSaved.length
          ? "No saved filters for this pattern: save some on the history page."
          : "No saved filters yet: save some on the history page."}
      </div>
    );
  }

  const fitting = saved.filter((s) => fits(prediction, s.filters));
  const notFitting = saved.filter((s) => !fits(prediction, s.filters));

  return (
    <div className="mt-2.5 space-y-2 rounded-lg border border-white/5 bg-black/20 px-2.5 py-2">
      <Row label="Fits" tone="text-emerald-300" list={fitting} items={items} />
      <Row label="Doesn't fit" tone="text-rose-300" list={notFitting} items={items} dim />
    </div>
  );
}

function Row({
  label,
  tone,
  list,
  items,
  dim,
}: {
  label: string;
  tone: string;
  list: SavedFilter[];
  items: HistoryItem[] | null;
  dim?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <span className={`w-16 shrink-0 pt-0.5 text-[10px] font-semibold uppercase tracking-wider ${tone}`}>
        {label} <span className="text-zinc-500">{list.length}</span>
      </span>
      <div className={`flex flex-wrap gap-1.5 ${dim ? "opacity-50" : ""}`}>
        {list.length ? list.map((s) => <Chip key={s.id} saved={s} items={items} />) : <span className="text-[11px] text-zinc-600">–</span>}
      </div>
    </div>
  );
}

/** A saved filter as its history-page chip shows it: profit over finished predictions and its pattern dots. */
function Chip({ saved, items }: { saved: SavedFilter; items: HistoryItem[] | null }) {
  const list = items ? matching(items, saved.filters) : null;
  const profit = list ? profitOf(list) : 0;
  return (
    <span
      title={`${describe(saved.filters)}${list ? `\n${list.length} finished predictions` : ""}`}
      className={[
        "flex items-center gap-1 rounded-full border border-white/10 bg-zinc-800/60 px-2 py-px text-[11px] font-semibold tabular",
        profit > 0 ? "text-emerald-300" : profit < 0 ? "text-rose-300" : "text-zinc-300",
      ].join(" ")}
    >
      {list ? signed(profit) : "…"}
      {PATTERNS.filter((p) => saved.filters.patterns[p.strength]).map((p) => (
        <span key={p.strength} className={`h-1.5 w-1.5 rounded-full ${savedDot(saved, p.strength)}`} />
      ))}
    </span>
  );
}
