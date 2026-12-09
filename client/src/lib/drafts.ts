/**
 * Screens keep unfinished work (customer details, seller photo, Aadhaar…) in memory so it
 * survives switching menus. All of it is wiped on sign-out so the next person on the same
 * computer never sees it.
 */
const clearers = new Set<() => void>();
export function registerDraft(clear: () => void) { clearers.add(clear); }
export function clearDrafts() { clearers.forEach((c) => c()); }
