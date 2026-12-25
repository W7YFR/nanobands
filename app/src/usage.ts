/* How the app is used: every visit count the app sends, in one place.
 *
 * A screen says what happened, as `usage.liveStarted()`. This module decides
 * what that counts as, and whether it counts each time or once per load.
 * count.ts sends it. Nothing else in the app names an event or calls
 * count.ts.
 *
 * What a count may carry is in count.ts and on the privacy page
 * (app/public/privacy.html). A new event here keeps to both. No count names
 * a frequency, an SWR, a file name, a device or a setting.
 */

import { count } from "./count";

/** What the page shows: the landing, or the page with a photo, a file or a
 *  NanoVNA sweep open, and the Smith chart. */
export type Page = "landing" | "photo" | "file" | "nanovna" | "smith";

/** What reading a new photo came to. */
export type PhotoResult = "read" | "no-grid" | "no-sweep" | "not-screen" | "failed";

/** Why a file did not open. */
export type OpenFailure = "no-s11" | "image" | "heic" | "zip" | "no-sweeps";

/** A fix to how a photo was read: a corner dragged, a pen stroke, a frequency reference. */
export type PhotoFix = "corners" | "pen" | "reference";

/** What Export saved. */
export type Export = "photo" | "chart" | "smith" | "csv" | "s1p";

/** Count `event` each time. */
const each = (event: string): void => count(event, "event");
/** Count `event` the first time in this load. */
const once = (event: string): void => count(event, "once");

/** The count's name for what reading a photo came to. */
const PHOTO: Record<PhotoResult, string> = {
  "read": "photo-read",
  "no-grid": "photo-no-grid",
  "no-sweep": "photo-no-sweep",
  "not-screen": "photo-not-screen",
  "failed": "photo-read-failed",
};

/** The count's name for a fix to a photo. */
const FIX: Record<PhotoFix, string> = { corners: "corners-edited", pen: "pen-fix", reference: "frequency-reference" };

export const usage = {
  /** The app loaded: count errors nothing caught, an install, and opening as an installed app. */
  watch(): void {
    window.addEventListener("error", () => once("error"));
    window.addEventListener("unhandledrejection", () => once("error"));
    window.addEventListener("appinstalled", () => each("installed"));
    if (window.matchMedia?.("(display-mode: standalone)").matches) once("opened-installed");
  },

  /** A page is on show. Each page counts once per load. */
  page(page: Page): void {
    count(page, "page");
  },

  /** A photo opened. */
  photoOpened(): void {
    each("photo-opened");
  },

  /** Reading a new photo came to `result`. */
  photoRead(result: PhotoResult): void {
    each(PHOTO[result]);
  },

  /** A Touchstone file or Export's All (.zip) opened. */
  fileOpened(kind: "s1p" | "zip"): void {
    each(`${kind}-opened`);
  },

  /** A file did not open. */
  openFailed(why: OpenFailure): void {
    each(`open-failed-${why}`);
  },

  /** A file came in by a drop or a paste. Browsing is the rest. */
  fileCame(how: "drop" | "paste"): void {
    each(how === "drop" ? "file-dropped" : "file-pasted");
  },

  /** A photo's reading was fixed by hand. Each fix counts once per load. */
  photoFixed(fix: PhotoFix): void {
    once(FIX[fix]);
  },

  /** A NanoVNA connected. */
  vnaConnected(): void {
    each("vna-connected");
  },

  /** A NanoVNA did not connect. */
  vnaFailed(): void {
    each("vna-failed");
  },

  /** A connected NanoVNA went away, as when it is unplugged or turned off. */
  vnaUnplugged(): void {
    each("vna-unplugged");
  },

  /** This browser cannot connect over Web Serial. */
  noWebSerial(): void {
    once("no-web-serial");
  },

  /** Live sweeps started. */
  liveStarted(): void {
    each("live-started");
  },

  /** A fine sweep of one band, or of every band with All bands. */
  fine(all: boolean): void {
    each(all ? "fine-all" : "fine-band");
  },

  /** A calibration slot was recalled. */
  slotRecalled(): void {
    each("slot-recalled");
  },

  /** Read read the calibration slots on the NanoVNA. */
  slotsRead(): void {
    each("slots-read");
  },

  /** The Shell opened. */
  shellOpened(): void {
    each("shell-opened");
  },

  /** Keep kept the sweep. */
  sweepKept(): void {
    each("sweep-kept");
  },

  /** A kept sweep was added from a file. */
  keptFileAdded(): void {
    each("kept-file-added");
  },

  /** Export saved `what`, as one file or as a .zip. */
  exported(what: Export, zip: boolean): void {
    each(`export-${what}${zip ? "-zip" : ""}`);
  },

  /** The terms were agreed to. */
  termsAgreed(): void {
    each("terms-agreed");
  },

  /** Clear emptied the page. */
  cleared(): void {
    each("cleared");
  },
};
