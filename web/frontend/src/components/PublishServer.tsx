import { Check, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchPublishSettings, savePublishSettings, type PublishSettings } from "../api";

/** Header control for the el Torneo server's base URL the Publish buttons send to. */
export default function PublishServer() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<PublishSettings | null>(null);
  const [value, setValue] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [message, setMessage] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchPublishSettings()
      .then((s) => {
        setSettings(s);
        setValue(s.base_url);
      })
      .catch((e) => setMessage(e instanceof Error ? e.message : String(e)));
  }, []);

  // Close when clicking outside
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const save = async (url = value) => {
    setState("saving");
    try {
      const s = await savePublishSettings(url.trim());
      setSettings(s);
      setValue(s.base_url);
      setState("saved");
      setMessage("");
    } catch (e) {
      setState("error");
      setMessage(e instanceof Error ? e.message : "Invalid URL");
    }
  };

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title={settings ? `Publish server: ${settings.base_url}` : "Publish server"}
        className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm font-medium transition hover:bg-white/10"
      >
        <Server size={16} />
        <span className="hidden max-w-44 truncate font-mono text-xs text-zinc-300 md:inline">
          {settings?.base_url.replace(/^https?:\/\//, "") ?? "Publish server"}
        </span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-2 w-96 rounded-xl border border-white/10 bg-zinc-900 p-4 shadow-2xl shadow-black/50">
          <label className="mb-1.5 block text-xs font-medium text-zinc-400">el Torneo server base URL</label>
          <div className="flex gap-2">
            <input
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setState("idle");
              }}
              onKeyDown={(e) => e.key === "Enter" && save()}
              placeholder="http://host:port"
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-800 px-2.5 py-1.5 font-mono text-sm text-white placeholder:text-zinc-500 focus:border-indigo-400 focus:outline-none"
            />
            <button
              onClick={() => save()}
              disabled={state === "saving" || !value.trim() || value.trim() === settings?.base_url}
              className="flex items-center gap-1 rounded-lg bg-indigo-500 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-50"
            >
              {state === "saved" && value.trim() === settings?.base_url ? <Check size={14} /> : null}
              {state === "saving" ? "Saving…" : "Save"}
            </button>
          </div>
          {settings && (
            <p className="mt-2 break-all text-[11px] text-zinc-500">
              Publishes to <span className="font-mono text-zinc-400">{(value.trim() || settings.base_url).replace(/\/+$/, "")}{settings.path}</span>
            </p>
          )}
          {state === "error" && <p className="mt-2 text-xs text-rose-300">{message}</p>}
          {settings && settings.base_url !== settings.default_base_url && (
            <button
              onClick={() => save(settings.default_base_url)}
              className="mt-2 text-[11px] text-zinc-400 underline hover:text-white"
            >
              Reset to {settings.default_base_url}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
