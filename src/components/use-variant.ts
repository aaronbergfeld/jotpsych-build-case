"use client";

import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_VARIANT, getVariant, setVariant, type Variant } from "@/lib/variant";

// React binding for src/lib/variant.ts (the one variant mechanism, shared with the event
// logger's variant tag). The server snapshot is the default, so SSR and hydration agree.
const EVENT = "jp-variant-change";

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useVariant(): [Variant, (v: Variant) => void] {
  const variant = useSyncExternalStore(subscribe, getVariant, () => DEFAULT_VARIANT);
  const set = useCallback((v: Variant) => {
    setVariant(v);
    // ?variant= in the URL outranks storage: drop it so the switch takes effect.
    const url = new URL(window.location.href);
    if (url.searchParams.has("variant")) {
      url.searchParams.delete("variant");
      window.history.replaceState(window.history.state, "", url);
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [variant, set];
}
