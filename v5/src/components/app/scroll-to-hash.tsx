"use client";

import { useEffect } from "react";

/**
 * Client navigations to the same path keep the hash and do not scroll to it.
 * The portfolio KPI cards rely on `#jobs` to land on the table.
 *
 * Wait until the document has finished streaming. Scrolling while a Suspense
 * segment is still a hidden node lets the browser move that node before
 * React's `$RS` reveal script runs.
 */
export function ScrollToHash({ id }: { id: string }) {
  useEffect(() => {
    const scroll = () => {
      if (window.location.hash !== `#${id}`) return;
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    };
    if (document.readyState === "complete") scroll();
    else window.addEventListener("load", scroll, { once: true });
    window.addEventListener("hashchange", scroll);
    return () => {
      window.removeEventListener("load", scroll);
      window.removeEventListener("hashchange", scroll);
    };
  }, [id]);
  return null;
}
