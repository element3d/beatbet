export type Phase = "upcoming" | "live" | "finished" | "other";

export type RoundState = "positive" | "negative" | "open" | "out_of_reach" | "no_data";

export interface Pattern {
  min_side: number;
  text: string;
  positive: number;
  total: number;
  pct: number;
  default: boolean;
  round_fits: boolean | null;
}

export interface RoundStatus {
  matches: number;
  min_side: number;
  league_positive_pct: number | null;
  patterns: Pattern[];
  state: RoundState;
  wins?: number;
  not_wins?: number;
  remaining?: number;
  missing?: number;
  short_side?: "wins" | "not_wins" | null;
}

export interface Team {
  id: number;
  name: string;
  logo: string | null;
  goals: number | null;
}

export interface LastMatch {
  fixture_id: number;
  kickoff: number;
  status: string;
  phase: Phase;
  elapsed: number | null;
  round: number;
  league: { id: number; name: string; country: string | null; logo: string | null; flag: string | null };
  home: Team;
  away: Team;
  round_status: RoundStatus | null;
  prediction: Prediction | null;
  /** The match has a post in the Telegram channel. */
  telegram_posted: boolean;
}

/** The pick if that team is the favourite, for entering odds by hand. */
export type PickOptions = Partial<Record<"home" | "away", { code: string; label: string }>>;

/** A complete round whose last match has no odds: the favourite and pick odds must be entered by hand
 *  before its prediction can be rebuilt. */
export interface PendingRebuild {
  pending_rebuild: true;
  needs_manual: true;
  has_odds: false;
  options: PickOptions;
}

export type Prediction = FullPrediction | PendingRebuild;

export interface OddsCheck {
  /** The match's Soccerway odds page, null when not looked up yet or not found. */
  soccerway_url: string | null;
  soccerway_found: boolean;
  /** API-Football's 1X2 odds, to compare with Soccerway's. */
  api_market: { w1: number; x: number; w2: number } | null;
  /** Soccerway and API-Football name different favourites. */
  favourite_conflict: boolean;
}

export interface FullPrediction {
  pending_rebuild: false;
  /** No odds yet: enter the favourite and the pick's odds by hand. */
  needs_manual: boolean;
  options?: PickOptions;
  /** Where the odds come from: Soccerway's 1xBet (the data files' source), API-Football, or entered by hand. */
  odds_source?: "soccerway" | "api" | "manual";
  /** The pick odds were corrected by hand (read from Soccerway's app): 1/odds stands for the bookmaker's chance. */
  corrected?: boolean;
  odds_check: OddsCheck;
  /** Probability below the minimum (45%) or low_bookmaker: shown greyed out, not counted in the day summary. */
  low_probability?: boolean;
  /** The bookmaker gives the pick at most 30%. */
  low_bookmaker?: boolean;
  /** The pattern this last match decides: it fits exactly when the pick comes in. */
  pattern: { min_side: number; text: string; pct: number; positive: number; total: number };
  /** The pattern compared with the league's default one (a stricter one gives no prediction). */
  strength: "default" | "weaker";
  /** The pattern's fit %, used in the probability. */
  pattern_pct: number;
  /** The league's default pattern fit %, as the history page filters on. */
  default_pattern_pct: number | null;
  pick_fav_wins: boolean;
  /** The round's split of its other matches, which the prediction is made from. */
  before: { wins: number; not_wins: number };
  /** Rebuilt after the round completed: this match's result was taken back out of the final split,
   *  and the pattern counts every other finished round of the data file. */
  reconstructed: boolean;
  odds_fetched_at: number | null;
  has_odds: boolean;
  code?: string;
  label?: string;
  odds?: number;
  /** Chance of the pick in %: (pattern_coef * pattern.pct + bookmaker_probability) / 2. */
  probability?: number;
  /** Chance of the pick from the bookmaker's 1X2 odds with the margin removed, in %. */
  bookmaker_probability?: number;
  /** Weight of the pattern's fit %: 1 for the default pattern, lower for the weaker one. */
  pattern_coef?: number;
  bookmaker?: string | null;
  market?: {
    w1: number;
    x: number;
    w2: number;
    /** 1xBet's double chance odds (Soccerway odds only), null where it had none */
    double_chance?: { "1X": number | null; "12": number | null; X2: number | null };
  } | null;
  favourite?: "home" | "away";
  /** null for odds entered by hand: without the favourite's own odds it cannot be judged. */
  safe?: boolean | null;
  result?: "won" | "lost" | null;
  /** The opposite pick (W1 <-> X2, W2 <-> 1X): wins exactly when this one loses. odds is null without
   *  the bookmaker's 1X2 market (odds entered by hand). */
  reverse?: ReversePick;
}

export interface ReversePick {
  code: string;
  label: string;
  odds: number | null;
}

/** A finished last match with a settled prediction, for the history page. */
export interface HistoryItem {
  fixture_id: number;
  kickoff: number;
  round: number;
  league: { id: number; name: string; country: string | null; flag: string | null };
  home: { name: string; goals: number | null };
  away: { name: string; goals: number | null };
  strength: "default" | "weaker";
  pattern: string;
  code: string;
  label: string;
  odds: number;
  probability: number;
  /** The pick's chance by the odds (100 / odds, or the bookmaker's margin-free implied %). */
  bookmaker_probability: number;
  /** The league's default pattern fit %, over the data file's finished rounds (but the match's own). */
  default_pattern_pct: number | null;
  odds_source: "soccerway" | "api" | "manual";
  result: "won" | "lost";
  /** The opposite pick (W1 <-> X2, W2 <-> 1X): wins exactly when this one loses. odds is null without
   *  the bookmaker's 1X2 market (odds entered by hand). */
  reverse: ReversePick;
}

export interface SyncState {
  running: boolean;
  done: number;
  total: number;
  current: string | null;
  errors: string[];
  started_at: number | null;
  finished_at: number | null;
}

export interface Meta {
  leagues: number;
  fixtures: number;
  last_synced_at: number | null;
  sync: SyncState;
}

export interface League {
  id: number;
  name: string;
  country: string | null;
  logo: string | null;
  flag: string | null;
}

export interface RoundTotals {
  rounds: number;
  wins: number;
  losses: number;
}

export interface LeagueTotal {
  id: number;
  name: string;
  /** Every round of the data file */
  all: RoundTotals;
  /** Only rounds with the full match count */
  complete: RoundTotals;
}

/** Claude's verdict on a prediction (POST /api/analysis/{fixture_id}). */
export interface Analysis {
  fixture_id: number;
  created_at: number;
  /** Made after kick-off from pre-match data only */
  backtest?: boolean;
  model: string;
  verdict: {
    verdict: "bet" | "bet_opposite" | "skip";
    stake: 0 | 10 | 15 | 20;
    confidence: "none" | "low" | "medium" | "strong";
    bet_code: string;
    bet_odds: number | null;
    win_chance: number;
    headline: string;
    reasons: string[];
    risks: string[];
  };
}
