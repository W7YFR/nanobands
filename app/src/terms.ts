/* The terms of use, and whether this browser agreed to them.
 *
 * The terms have a version of their own, apart from the app's. A change to
 * what `app/public/terms.html` asks you to agree to raises it, in the same
 * change. A test holds the page's hashes for each version, so an edit
 * without a raise fails it. An edit that changes nothing you agree to adds
 * its hash to the version instead.
 * Agreeing records the terms version and the app version it was given on.
 * An agreement to an older terms version is no agreement: the banner comes
 * back until it is given again.
 */

/** The terms' version. Raise it with each change to what `app/public/terms.html` asks you to agree to. */
export const TERMS_VERSION = 2;

const KEY = "nanobands-terms";

/** What agreeing records: the terms version agreed to, and the app version it was given on. */
export interface Agreement { terms: number; app: string }

/** Whether this browser agreed to the current terms. Storage that cannot be read holds no agreement. */
export function agreed(): boolean {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Agreement> | null;
    return typeof a?.terms === "number" && a.terms >= TERMS_VERSION;
  } catch {
    return false;
  }
}

/** Record agreement to the current terms, given on app version `app`. */
export function agree(app: string): void {
  const a: Agreement = { terms: TERMS_VERSION, app };
  try { localStorage.setItem(KEY, JSON.stringify(a)); } catch { /* storage blocked: the banner comes back next time */ }
}
