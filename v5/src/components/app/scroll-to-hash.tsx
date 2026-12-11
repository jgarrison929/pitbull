"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";

/**
 * Client navigations to the same path keep the hash and do not scroll to it.
 * The portfolio KPI cards rely on `#jobs` to land on the table.
 */
export function ScrollToHash({ id }: { id: string }) {
  const query = useSearchParams().toString();
  useEffect(() => {
    if (window.location.hash !== `#${id}`) return;
    const scroll = () => {
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    };
    scroll();
    const frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [id, query]);
  return null;
}
