import { useEffect, useState } from "react";

const nowSec = () => Math.floor(Date.now() / 1000);

/** Current Unix time in seconds, refreshed every `intervalMs`. Keeps render pure. */
export function useNowSec(intervalMs = 30_000) {
  const [now, setNow] = useState(nowSec);
  useEffect(() => {
    const id = setInterval(() => setNow(nowSec()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
