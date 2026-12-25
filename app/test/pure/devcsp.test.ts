/* The page's CSP, and the dev server's one loosening of it.
 *
 * index.html lets the page connect only to this site and the visit counter.
 * The dev server's hot updates come over a WebSocket, which that policy
 * blocks. So the served page lets the socket through, and the built page
 * does not. A rewrite by pattern can do too much, as cwt found: one that hit
 * the comment above the tag swallowed the tag and switched the policy off.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import config from "../../../vite.config";

const INDEX = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

/** Where the page may connect: this site and the visit counter, and nowhere else. */
const OUTBOUND = "connect-src 'self' https://w7yfr.goatcounter.com/count";

/** The policy the browser enforces, read off the tag, not the comment above it. */
function policy(html: string): string[] {
  const tag = html.match(/<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i)?.[0];
  if (!tag) throw new Error("no Content-Security-Policy meta tag in index.html");
  return tag.match(/content="([^"]*)"/)![1]!.split(";").map((d) => d.trim()).filter(Boolean);
}

/** The plugin, found the way vite finds it. */
function devCsp(): { name: string; apply?: string; transformIndexHtml(html: string): string } {
  const plugins = ((config as { plugins?: unknown[] }).plugins ?? []).flat(9);
  const found = plugins.find((p) => typeof p === "object" && p !== null && (p as { name?: string }).name === "dev-csp");
  if (!found) throw new Error("no dev-csp plugin in the vite config");
  return found as ReturnType<typeof devCsp>;
}

describe("the page's content policy", () => {
  it("lets the built page connect only to this site and the visit counter", () => {
    expect(policy(INDEX).find((d) => d.startsWith("connect-src"))).toBe(OUTBOUND);
  });

  it("starts workers only from this site, and runs no script from anywhere else", () => {
    expect(policy(INDEX)).toContain("worker-src 'self'");
    expect(policy(INDEX)).toContain("script-src 'self'");
  });

  it("is loosened for the dev server, and only there", () => {
    const p = devCsp();
    expect(p.apply).toBe("serve");
    const connect = policy(p.transformIndexHtml(INDEX)).find((d) => d.startsWith("connect-src"))!;
    expect(connect).toMatch(/\bws:/);
    expect(connect).toContain("https://w7yfr.goatcounter.com/count");
  });

  it("loosens that one directive and nothing else", () => {
    const before = policy(INDEX), after = policy(devCsp().transformIndexHtml(INDEX));
    expect(after.length).toBe(before.length);
    expect(before.filter((d, i) => d !== after[i])).toEqual([OUTBOUND]);
  });

  it("passes a page with no policy through as it is", () => {
    const bare = "<!doctype html>\n<html><head><title>x</title></head><body></body></html>";
    expect(devCsp().transformIndexHtml(bare)).toBe(bare);
  });

  it("leaves the comment, the tag's place and the rest of the page alone", () => {
    const served = devCsp().transformIndexHtml(INDEX);
    expect(served.length - INDEX.length).toBe(" ws: wss:".length);
    expect(served.match(/<meta/g)!.length).toBe(INDEX.match(/<meta/g)!.length);
    expect(served.slice(0, served.indexOf("<meta http-equiv"))).toBe(INDEX.slice(0, INDEX.indexOf("<meta http-equiv")));
  });
});
