/* The page under its own CSP, in real Chromium.
 *
 * The test runner serves its own page, with no policy. So this loads the
 * app's index.html in a frame, with the policy as it ships, and uses it: a
 * real photo opens and Tesseract reads its text in its worker, from its
 * WebAssembly core and its English data. Then Terms opens in its dialog,
 * read from terms.html. Any request or worker the policy refuses fails the
 * test, and says what was refused.
 */

import { afterAll, describe, expect, it } from "vitest";
import photo from "../data/random-wire-3-55mhz.jpg?url";

async function until(test: () => boolean, ms = 60000): Promise<void> {
  const t0 = performance.now();
  while (!test()) {
    if (performance.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

const frame = document.createElement("iframe");
frame.style.cssText = "width:1280px;height:900px;border:0";
/** What the policy refused, as directive and address. */
const refused: string[] = [];

afterAll(() => frame.remove());

describe("the page under its own CSP", () => {
  it("loads with the policy as it ships", async () => {
    const page = await (await fetch("/index.html")).text();
    expect(page).toContain('http-equiv="Content-Security-Policy"');
    frame.src = "/index.html";
    document.body.append(frame);
    await until(() => !!frame.contentDocument?.querySelector("#landOpen"));
    const doc = frame.contentDocument!;
    doc.addEventListener("securitypolicyviolation", (e) => refused.push(`${e.effectiveDirective} ${e.blockedURI}`));
    // Vitest sends each dynamic import() through a helper of its own page.
    // The frame has none, so it gets one that only imports.
    (frame.contentWindow as Window & { __vitest_browser_runner__?: unknown }).__vitest_browser_runner__ = {
      wrapDynamicImport: (load: () => Promise<unknown>) => load(),
    };
    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "";
    expect(meta).toContain("connect-src 'self'");
  });

  it("reads a photo's text with Tesseract, with nothing refused", async () => {
    const doc = frame.contentDocument!, win = frame.contentWindow! as Window & typeof globalThis;
    const blob = await (await fetch(photo)).blob();
    const input = doc.querySelector<HTMLInputElement>("#file")!;
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([blob], "sweep.jpg", { type: "image/jpeg" }));
    input.files = dt.files;
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    await until(() => /Sweep read|The photo says|No sweep|doesn't look|Couldn't read/.test(doc.querySelector("#ocrNote")?.textContent ?? ""));
    expect(refused).toEqual([]);
    expect(doc.querySelector("#ocrNote")!.textContent).toContain("Sweep read from the photo");
  }, 90000);

  it("reads Terms into its dialog, with nothing refused", async () => {
    const doc = frame.contentDocument!, win = frame.contentWindow! as Window & typeof globalThis;
    doc.querySelector<HTMLAnchorElement>("#termsLink")!.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await until(() => (doc.querySelector('[data-testid="doc-terms"] .prose')?.textContent ?? "").includes("What NanoBands does"));
    expect(refused).toEqual([]);
  });

  it("refuses a request to any other address", async () => {
    const win = frame.contentWindow! as Window & typeof globalThis;
    await expect(win.fetch("https://example.org/")).rejects.toThrow();
    await until(() => refused.length > 0, 5000);
    expect(refused).toEqual(["connect-src https://example.org/"]);
  });
});
