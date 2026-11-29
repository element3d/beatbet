import { FileText, RotateCcw, Save, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchDataFile, fetchLeagueTotals, saveDataFile } from "../api";
import type { LeagueTotal } from "../types";

const fileOfHash = (): number | null => {
  const id = Number(window.location.hash.match(/^#\/files\/(\d+)/)?.[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
};

interface Check {
  error: string | null;
  rounds: number;
  wins: number;
  losses: number;
}

/** The same rules the backend checks before saving: blank lines, "r<number>" headers, each followed by one
 *  "<wins> <not wins>" line. */
function check(content: string): Check {
  const seen = new Set<number>();
  let current: number | null = null;
  let hasSplit = true;
  let wins = 0;
  let losses = 0;
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const at = `Line ${i + 1}`;
    if (!line) continue;
    const round = line.match(/^r(\d+)$/);
    const split = line.match(/^(\d+)\s+(\d+)$/);
    const fail = (error: string): Check => ({ error, rounds: seen.size, wins, losses });
    if (round) {
      if (!hasSplit) return fail(`${at}: round r${current} has no split line`);
      current = Number(round[1]);
      if (seen.has(current)) return fail(`${at}: round r${current} appears twice`);
      seen.add(current);
      hasSplit = false;
    } else if (split) {
      if (current === null) return fail(`${at}: split before any round header`);
      if (hasSplit) return fail(`${at}: round r${current} has more than one split line`);
      hasSplit = true;
      wins += Number(split[1]);
      losses += Number(split[2]);
    } else {
      return fail(`${at}: expected "r<round>" or "<wins> <not wins>", got "${line}"`);
    }
  }
  if (!hasSplit) return { error: `Round r${current} has no split line`, rounds: seen.size, wins, losses };
  return { error: null, rounds: seen.size, wins, losses };
}

/** Edit a league's data/<id>.txt from the browser. */
export default function Files() {
  const [leagues, setLeagues] = useState<LeagueTotal[]>([]);
  const [leagueId, setLeagueId] = useState<number | null>(fileOfHash);
  const [saved, setSaved] = useState("");
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const dirty = text !== saved;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const loadLeagues = useCallback(() => {
    fetchLeagueTotals()
      .then(setLeagues)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(loadLeagues, [loadLeagues]);

  // Follow the hash; leaving unsaved changes needs a confirmation
  useEffect(() => {
    const onHash = () => {
      const id = fileOfHash();
      if (id === leagueId) return;
      if (dirtyRef.current && !window.confirm("Discard unsaved changes?")) {
        history.replaceState(null, "", leagueId ? `#/files/${leagueId}` : "#/files");
        return;
      }
      setLeagueId(id);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [leagueId]);

  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  useEffect(() => {
    setNotice(null);
    setError(null);
    if (leagueId === null) {
      setSaved("");
      setText("");
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetchDataFile(leagueId)
      .then((f) => {
        if (cancelled) return;
        setSaved(f.content);
        setText(f.content);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [leagueId]);

  const result = useMemo(() => check(text), [text]);

  const onSave = useCallback(async () => {
    if (leagueId === null || !dirtyRef.current || result.error) return;
    setSaving(true);
    setError(null);
    try {
      const f = await saveDataFile(leagueId, text);
      setSaved(f.content);
      setText(f.content);
      setNotice(`Saved · ${f.rounds} rounds`);
      loadLeagues();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [leagueId, text, result.error, loadLeagues]);

  // Ctrl+S / Cmd+S saves
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        onSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSave]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? leagues.filter((l) => l.name.toLowerCase().includes(q) || String(l.id) === q) : leagues;
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [leagues, query]);

  const current = leagues.find((l) => l.id === leagueId);
  const lineCount = text.split("\n").length;

  return (
    <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
      <aside className="space-y-3 lg:sticky lg:top-6 lg:self-start">
        <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm">
          <Search size={14} className="text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search league"
            className="w-full bg-transparent outline-none placeholder:text-zinc-600"
          />
        </label>
        <div className="max-h-[70vh] overflow-y-auto rounded-2xl border border-white/10 bg-zinc-900/60 p-1">
          {shown.map((l) => (
            <a
              key={l.id}
              href={`#/files/${l.id}`}
              className={[
                "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm transition",
                l.id === leagueId ? "bg-white/10 text-white" : "text-zinc-400 hover:bg-white/5 hover:text-white",
              ].join(" ")}
            >
              <span className="truncate">{l.name}</span>
              <span className="tabular shrink-0 text-xs text-zinc-600">{l.id}.txt</span>
            </a>
          ))}
        </div>
      </aside>

      <main className="space-y-3">
        {leagueId === null ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 py-20 text-center">
            <FileText className="mb-3 text-zinc-600" size={32} />
            <p className="font-medium text-zinc-300">Pick a league to edit its data file</p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">
                  {current?.name ?? `League ${leagueId}`}
                  {dirty && <span className="ml-2 text-amber-300">•</span>}
                </h2>
                <p className="text-xs text-zinc-500">
                  data/{leagueId}.txt · {result.rounds} rounds ·{" "}
                  <span className="text-emerald-300">{result.wins}</span> /{" "}
                  <span className="text-rose-300">{result.losses}</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                {notice && !dirty && <span className="text-xs text-emerald-300">{notice}</span>}
                <button
                  onClick={() => setText(saved)}
                  disabled={!dirty || saving}
                  className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm font-medium transition hover:bg-white/10 disabled:opacity-40"
                >
                  <RotateCcw size={14} />
                  Revert
                </button>
                <button
                  onClick={onSave}
                  disabled={!dirty || saving || !!result.error}
                  title="Save (Ctrl+S)"
                  className="flex items-center gap-2 rounded-xl bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                >
                  <Save size={14} />
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            </div>

            {(result.error || error) && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
                {result.error ?? error}
              </div>
            )}

            {loading ? (
              <div className="h-[60vh] animate-pulse rounded-2xl border border-white/5 bg-zinc-900/60" />
            ) : (
              <div className="flex overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/60 font-mono text-sm leading-6">
                <pre
                  aria-hidden
                  className="select-none border-r border-white/5 px-3 py-3 text-right text-zinc-600"
                >
                  {Array.from({ length: lineCount }, (_, i) => i + 1).join("\n")}
                </pre>
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  spellCheck={false}
                  rows={Math.max(lineCount, 20)}
                  className="w-full resize-none overflow-hidden bg-transparent px-3 py-3 text-zinc-200 outline-none"
                />
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
