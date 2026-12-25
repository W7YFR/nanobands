// @vitest-environment-options {"url":"https://www.w7yfr.com/nanobands/?x=abc"}
/* What visit counts go out in one load, and what each names. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The paths, events and referrers of the counts sent. */
function sentCounts(beacon: ReturnType<typeof vi.fn>): Array<{ p: string | null; e: string | null; r: string | null }> {
  return beacon.mock.calls.map(([u]) => {
    const q = new URL(u as string).searchParams;
    return { p: q.get("p"), e: q.get("e"), r: q.get("r") };
  });
}

/** The paths of the counts sent. */
const paths = (beacon: ReturnType<typeof vi.fn>) => sentCounts(beacon).map((c) => c.p);

/** A fresh load of the module, so nothing counted before carries over. */
const fresh = async () => (await import("@/usage")).usage;

describe("visit counts", () => {
  let beacon: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("DEV", false);
    beacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    Object.defineProperty(document, "referrer", { value: "https://example.org/forum/thread?id=7", configurable: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("count each page once per load and each event each time, under nanobands", async () => {
    const usage = await fresh();
    usage.noWebSerial();
    usage.page("landing");
    usage.page("photo");
    usage.page("landing");
    usage.photoOpened();
    usage.photoOpened();
    expect(sentCounts(beacon)).toEqual([
      { p: "nanobands/no-web-serial", e: "true", r: null },
      { p: "/nanobands/landing", e: null, r: "https://example.org" },
      { p: "/nanobands/photo", e: null, r: null },
      { p: "nanobands/photo-opened", e: "true", r: null },
      { p: "nanobands/photo-opened", e: "true", r: null },
    ]);
  });

  it("name what reading a photo came to, and why a file did not open", async () => {
    const usage = await fresh();
    for (const r of ["read", "no-grid", "no-sweep", "not-screen", "failed"] as const) usage.photoRead(r);
    for (const w of ["no-s11", "image", "heic", "zip", "no-sweeps"] as const) usage.openFailed(w);
    expect(paths(beacon)).toEqual([
      "nanobands/photo-read", "nanobands/photo-no-grid", "nanobands/photo-no-sweep", "nanobands/photo-not-screen", "nanobands/photo-read-failed",
      "nanobands/open-failed-no-s11", "nanobands/open-failed-image", "nanobands/open-failed-heic", "nanobands/open-failed-zip", "nanobands/open-failed-no-sweeps",
    ]);
  });

  it("count each fix to a photo and a browser with no Web Serial once per load", async () => {
    const usage = await fresh();
    usage.photoFixed("pen");
    usage.photoFixed("pen");
    usage.photoFixed("corners");
    usage.photoFixed("reference");
    usage.photoFixed("corners");
    usage.noWebSerial();
    usage.noWebSerial();
    expect(paths(beacon)).toEqual(["nanobands/pen-fix", "nanobands/corners-edited", "nanobands/frequency-reference", "nanobands/no-web-serial"]);
  });

  it("name the NanoVNA's events, the exports and the rest", async () => {
    const usage = await fresh();
    usage.vnaConnected();
    usage.vnaFailed();
    usage.vnaUnplugged();
    usage.liveStarted();
    usage.fine(false);
    usage.fine(true);
    usage.slotRecalled();
    usage.slotsRead();
    usage.shellOpened();
    usage.sweepKept();
    usage.keptFileAdded();
    usage.exported("s1p", true);
    usage.exported("chart", false);
    usage.fileOpened("zip");
    usage.fileCame("paste");
    usage.termsAgreed();
    usage.cleared();
    expect(paths(beacon)).toEqual([
      "nanobands/vna-connected", "nanobands/vna-failed", "nanobands/vna-unplugged", "nanobands/live-started",
      "nanobands/fine-band", "nanobands/fine-all", "nanobands/slot-recalled", "nanobands/slots-read", "nanobands/shell-opened",
      "nanobands/sweep-kept", "nanobands/kept-file-added", "nanobands/export-s1p-zip", "nanobands/export-chart",
      "nanobands/zip-opened", "nanobands/file-pasted", "nanobands/terms-agreed", "nanobands/cleared",
    ]);
  });

  it("count an error once per load, and an install each time", async () => {
    const usage = await fresh();
    usage.watch();
    window.dispatchEvent(new Event("error"));
    window.dispatchEvent(new Event("unhandledrejection"));
    window.dispatchEvent(new Event("appinstalled"));
    window.dispatchEvent(new Event("appinstalled"));
    expect(paths(beacon)).toEqual(["nanobands/error", "nanobands/installed", "nanobands/installed"]);
  });

  it("never send the page's own address", async () => {
    const usage = await fresh();
    usage.page("file");
    expect(beacon.mock.calls[0]![0]).not.toMatch(/abc|w7yfr\.com\/nanobands|forum/);
  });

  it("give the window's width", async () => {
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    const usage = await fresh();
    usage.page("nanovna");
    expect(new URL(beacon.mock.calls[0]![0] as string).searchParams.get("s")).toBe("390");
  });

  it("send nothing on the dev server, and say each count in the console instead", async () => {
    vi.stubEnv("DEV", true);
    vi.stubEnv("MODE", "development");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const usage = await fresh();
    usage.page("smith");
    usage.liveStarted();
    expect(beacon).not.toHaveBeenCalled();
    expect(info.mock.calls.map((c) => c[0])).toEqual([
      `[count] page /nanobands/smith, ${window.innerWidth}px wide, from https://example.org`,
      `[count] event nanobands/live-started, ${window.innerWidth}px wide`,
    ]);
    info.mockRestore();
  });

  it("send nothing in a test", async () => {
    vi.stubEnv("DEV", true);
    const usage = await fresh();
    usage.page("smith");
    expect(beacon).not.toHaveBeenCalled();
  });
});
