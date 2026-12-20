const RECENT_KEY = "episode-desk-recent-searches";
const MAX_RECENT = 6;

/** Read the most recent search terms, newest first. Never throws. */
export function readRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(0, MAX_RECENT)
      : [];
  } catch {
    return [];
  }
}

/** Remember a search term (2+ chars), deduped case-insensitively. */
export function rememberSearch(term: string): void {
  const clean = term.trim();
  if (clean.length < 2) return;
  try {
    const prev = readRecentSearches().filter(
      (x) => x.toLowerCase() !== clean.toLowerCase(),
    );
    window.localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([clean, ...prev].slice(0, MAX_RECENT)),
    );
  } catch {}
}

/** Forget all recently searched terms. */
export function clearRecentSearches(): void {
  try {
    window.localStorage.removeItem(RECENT_KEY);
  } catch {}
}
