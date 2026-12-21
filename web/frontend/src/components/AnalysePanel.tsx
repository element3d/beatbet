import { formatDistanceToNow } from "date-fns";
import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchAnalysis, fetchAnalysisRecord, runAnalysis, type AnalysisRecord } from "../api";
import type { Analysis } from "../types";

const VERDICTS: Record<Analysis["verdict"]["verdict"], { label: string; style: string }> = {
  bet: { label: "Bet", style: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" },
  bet_opposite: { label: "Bet the opposite", style: "border-amber-400/40 bg-amber-400/10 text-amber-200" },
  skip: { label: "Don't bet · risky", style: "border-rose-500/40 bg-rose-500/10 text-rose-200" },
};

/** The Analyse button and Claude's last verdict on the prediction: bet it, bet the opposite or skip, and how much. */
export default function AnalysePanel({ fixtureId, started }: { fixtureId: number; started: boolean }) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const [record, setRecord] = useState<{ live: AnalysisRecord; backtest: AnalysisRecord } | null>(null);

  useEffect(() => {
    let alive = true;
    fetchAnalysis(fixtureId)
      .then((a) => alive && setAnalysis(a))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [fixtureId]);

  useEffect(() => {
    if (open && analysis) fetchAnalysisRecord().then(setRecord).catch(() => {});
  }, [open, analysis]);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      setAnalysis(await runAnalysis(fixtureId));
      setOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const v = analysis?.verdict;
  const look = v ? VERDICTS[v.verdict] : null;

  return (
    <div className="mt-2.5 border-t border-white/5 pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={run}
          disabled={running}
          title={
            started
              ? "Backtest: your filters as saved before kick-off decide the bet, Claude checks red flags from pre-match data only"
              : "Your filters decide the bet and stake (good group: bet the pick, bad list: bet the reverse); Claude checks the football data for red flags"
          }
          className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-violet-400/30 bg-violet-500/10 px-2.5 py-1 text-[11px] font-semibold text-violet-200 transition hover:bg-violet-500/20 disabled:cursor-wait disabled:opacity-60"
        >
          <Sparkles size={12} className={running ? "animate-pulse" : ""} />
          {running ? "Analysing…" : `${analysis ? "Analyse again" : "Analyse"}${started ? " (backtest)" : ""}`}
        </button>
        {v && look && (
          <button
            onClick={() => setOpen((o) => !o)}
            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${look.style}`}
          >
            {analysis.backtest && <span className="rounded bg-white/10 px-1 text-[9px] uppercase tracking-wider">Backtest</span>}
            {look.label}
            {v.verdict !== "skip" && (
              <span className="tabular">
                {v.bet_code} {v.bet_odds != null && `@ ${v.bet_odds.toFixed(2)}`} · ${v.stake}
              </span>
            )}
            <span className="font-normal opacity-70">{open ? "▴" : "▾"}</span>
          </button>
        )}
      </div>
      {error && <div className="mt-2 text-[11px] text-rose-300">{error}</div>}
      {v && open && (
        <div className="mt-2 space-y-2 rounded-lg border border-white/5 bg-black/20 px-2.5 py-2 text-[11px]">
          <div className="text-zinc-100">{v.headline}</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-zinc-400 tabular">
            <span>
              Stake <span className="font-semibold text-white">${v.stake}</span>
              {v.verdict !== "skip" && <span className="text-zinc-500"> ({v.confidence})</span>}
            </span>
            {v.win_chance > 0 && (
              <span title="Hit rate of the filter group (or of the bad list's reverse picks) that chose this bet">
                Filter hit rate <span className="font-semibold text-white">{Math.round(v.win_chance)}%</span>
              </span>
            )}
          </div>
          {v.reasons.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-zinc-300">
              {v.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          {v.risks.length > 0 && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-rose-300/80">Red flags</div>
              <ul className="list-disc space-y-0.5 pl-4 text-zinc-400">
                {v.risks.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          )}
          {record && (
            <div className="space-y-0.5 text-[10px] text-zinc-500 tabular">
              <RecordLine label="AI record · live" r={record.live} />
              <RecordLine label="AI record · backtest" r={record.backtest} />
            </div>
          )}
          <div className="text-[10px] text-zinc-600">
            {analysis.model} · {formatDistanceToNow(analysis.created_at * 1000, { addSuffix: true })} · not financial advice
          </div>
        </div>
      )}
    </div>
  );
}

function RecordLine({ label, r }: { label: string; r: AnalysisRecord }) {
  if (!r.bets && !r.skips) return null;
  return (
    <div title="Settled by the match result. Skips: how the skipped picks turned out">
      {label}: {r.bets} bets · {r.won}–{r.lost} ·{" "}
      <span className={r.profit_usd > 0 ? "text-emerald-300" : r.profit_usd < 0 ? "text-rose-300" : ""}>
        {r.profit_usd >= 0 ? "+" : "−"}${Math.abs(r.profit_usd).toFixed(2)}
      </span>
      {r.roi_pct != null && ` (ROI ${r.roi_pct}%)`} · {r.skips} skips ({r.skipped_picks_that_lost} would have lost)
    </div>
  );
}
