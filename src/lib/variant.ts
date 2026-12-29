// Empty-bar variant for the A/B test (CONTEXT.md: Empty-bar variant).
// Client-safe. Slice 3 owns the real flag; this is the minimal shared getter it extends.
// Order: ?variant= in the URL (persisted), then localStorage, then the default.

export const VARIANTS = ["suggest", "blank"] as const;
export type Variant = (typeof VARIANTS)[number];
export const DEFAULT_VARIANT: Variant = "suggest";

const STORAGE_KEY = "jp.variant";

export function parseVariant(value: unknown): Variant | null {
  return typeof value === "string" && (VARIANTS as readonly string[]).includes(value) ? (value as Variant) : null;
}

/** The current clinician's variant. Call from effects or handlers, not during render (reads window). */
export function getVariant(): Variant {
  if (typeof window === "undefined") return DEFAULT_VARIANT;
  try {
    const fromUrl = parseVariant(new URLSearchParams(window.location.search).get("variant"));
    if (fromUrl) {
      window.localStorage.setItem(STORAGE_KEY, fromUrl);
      return fromUrl;
    }
    return parseVariant(window.localStorage.getItem(STORAGE_KEY)) ?? DEFAULT_VARIANT;
  } catch {
    return DEFAULT_VARIANT;
  }
}

export function setVariant(variant: Variant): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, variant);
  } catch {
    // storage unavailable: the default applies
  }
}
