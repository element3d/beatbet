import type { HistoryItem } from "../types";
import type { Filters, Strength } from "./History";

/** The pick's chance by its odds, 100 / odds, in %. */
export const oddsPct = (odds: number) => (odds > 0 ? 100 / odds : 0);

/** A % as the sliders see it: whole percent, so 54.9% is ≤ 54 and ≥ 54. */
export const whole = (v: number) => Math.floor(v + 1e-9);

/** The whole percent the odds sliders see: 54.95% (odds 1.82) counts as 54, so it is in 50–54. */
export const oddsBucket = (odds: number) => Math.min(100, Math.max(0, whole(oddsPct(odds))));

export type Goal = "profit" | "hit rate";

/** The six slider values giving the highest flat-stake profit (or with goal "hit rate" the highest
 *  share of won predictions) over the predictions of the checked patterns, among filters that keep at
 *  least minCount of them (more predictions win a tie, then more profit); null if none do.
 *
 *  Every slider keeps a value v iff min ≤ whole(v) ≤ max, so only the whole %s found in the data are
 *  worth trying as limits. Every default % range × every probability range is tried exhaustively; the
 *  probability range grows one value at a time, adding its items to per-odds-% buckets, and prefix sums
 *  over those buckets score every odds range at once. */
export function findBest(items: HistoryItem[], patterns: Record<Strength, boolean>, minCount: number, goal: Goal = "profit"): Filters | null {
  const raw = items
    .filter((i) => patterns[i.strength])
    .map((i) => ({
      def: whole(i.default_pattern_pct ?? 0),
      prob: whole(i.probability),
      bm: oddsBucket(i.odds),
      profit: i.result === "won" ? i.odds - 1 : -1,
      won: i.result === "won" ? 1 : 0,
    }));
  if (raw.length < minCount) return null;

  const distinct = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
  const defV = distinct(raw.map((x) => x.def));
  const probV = distinct(raw.map((x) => x.prob));
  const bmV = distinct(raw.map((x) => x.bm));
  const D = defV.length;
  const P = probV.length;
  const K = bmV.length;
  const pool = raw.map((x) => ({
    di: defV.indexOf(x.def),
    pi: probV.indexOf(x.prob),
    bi: bmV.indexOf(x.bm),
    profit: x.profit,
    won: x.won,
  }));

  // Items per default % index, to grow the default range one value at a time
  const byDef: (typeof pool)[] = Array.from({ length: D }, () => []);
  for (const x of pool) byDef[x.di].push(x);

  const bucketSum = new Float64Array(K);
  const bucketCnt = new Int32Array(K);
  const bucketWon = new Int32Array(K);
  const preWon = new Int32Array(K + 1);
  const preSum = new Float64Array(K + 1);
  const preCnt = new Int32Array(K + 1);
  let best: { score: number; profit: number; count: number; a: number; b: number; c: number; d: number; lo: number; hi: number } | null =
    null;

  for (let a = 0; a < D; a++) {
    // Items of the default range [a, b], grouped by probability index
    const byProb: (typeof pool)[] = Array.from({ length: P }, () => []);
    let defCount = 0;
    for (let b = a; b < D; b++) {
      for (const x of byDef[b]) byProb[x.pi].push(x);
      defCount += byDef[b].length;
      if (defCount < minCount) continue;

      // Items with probability index ≥ c, to stop once too few are left
      let fromC = defCount;
      for (let c = 0; c < P; c++) {
        if (c > 0) fromC -= byProb[c - 1].length;
        if (fromC < minCount) break;
        bucketSum.fill(0);
        bucketCnt.fill(0);
        bucketWon.fill(0);
        let total = 0;
        for (let d = c; d < P; d++) {
          for (const x of byProb[d]) {
            bucketSum[x.bi] += x.profit;
            bucketCnt[x.bi] += 1;
            bucketWon[x.bi] += x.won;
          }
          total += byProb[d].length;
          if (total < minCount || byProb[d].length === 0) continue; // an empty step repeats the last one
          for (let k = 0; k < K; k++) {
            preSum[k + 1] = preSum[k] + bucketSum[k];
            preCnt[k + 1] = preCnt[k] + bucketCnt[k];
            preWon[k + 1] = preWon[k] + bucketWon[k];
          }
          for (let lo = 0; lo < K; lo++) {
            if (preCnt[K] - preCnt[lo] < minCount) break;
            for (let hi = K - 1; hi >= lo; hi--) {
              const n = preCnt[hi + 1] - preCnt[lo];
              if (n < minCount) break;
              const p = preSum[hi + 1] - preSum[lo];
              const score = goal === "hit rate" ? (preWon[hi + 1] - preWon[lo]) / n : p;
              if (
                !best ||
                score > best.score + 1e-9 ||
                (Math.abs(score - best.score) <= 1e-9 && (n > best.count || (n === best.count && p > best.profit + 1e-9)))
              ) {
                best = { score, profit: p, count: n, a, b, c, d, lo, hi };
              }
            }
          }
        }
      }
    }
  }
  if (!best) return null;

  // An open end (nothing in the data beyond it) is shown as 0 or 100
  const low = (values: number[], i: number) => (i === 0 ? 0 : values[i]);
  const high = (values: number[], i: number) => (i === values.length - 1 ? 100 : values[i]);
  return {
    patterns,
    minDefaultPct: low(defV, best.a),
    maxDefaultPct: high(defV, best.b),
    minProbability: low(probV, best.c),
    maxProbability: high(probV, best.d),
    minBookmaker: low(bmV, best.lo),
    maxBookmaker: high(bmV, best.hi),
  };
}
