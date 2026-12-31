import { useEffect, useState } from "react";

const read = () => Math.max(1, window.devicePixelRatio || 1);

/** The screen's scaling, kept current when it changes or the pill moves to another screen. */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(read);
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const update = () => setDpr(read());
    query.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      query.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [dpr]);
  return dpr;
}
