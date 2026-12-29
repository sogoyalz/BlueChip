import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { toast } from "react-toastify";

import { API_URL } from "../../config";

const RETRY_MS = 5000;

/** The signed-in user's starred pairs. `saved` is null until they are known. */
export function useWatchlist() {
  const [saved, setSaved] = useState<ReadonlySet<string> | null>(null);
  // Pairs with a request in flight. A second press waits for the first answer,
  // or the server could receive the two in the wrong order.
  const busy = useRef(new Set<string>());

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      axios
        .get<{ symbols: string[] }>(`${API_URL}/api/watchlist`, { withCredentials: true })
        .then((res) => { if (!cancelled) setSaved(new Set(res.data.symbols)); })
        .catch(() => { if (!cancelled) timer = setTimeout(load, RETRY_MS); });
    };
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, []);

  /** Shows the change at once and takes it back if the server refuses it. */
  const setInWatchlist = useCallback(async (symbol: string, wanted: boolean) => {
    if (busy.current.has(symbol)) return;
    busy.current.add(symbol);
    const show = (included: boolean) => setSaved((current) => {
      const next = new Set(current);
      if (included) next.add(symbol); else next.delete(symbol);
      return next;
    });
    show(wanted);
    try {
      const url = `${API_URL}/api/watchlist/${symbol}`;
      if (wanted) await axios.put(url, {}, { withCredentials: true });
      else await axios.delete(url, { withCredentials: true });
    } catch {
      show(!wanted);
      toast.error("Could not save your watchlist. Please try again.", { toastId: "watchlist" });
    } finally {
      busy.current.delete(symbol);
    }
  }, []);

  return { saved, setInWatchlist };
}
