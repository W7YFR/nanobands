/* The terms page and its version. An edit to the terms without a raise of
 * TERMS_VERSION would leave each agreement standing for terms nobody agreed
 * to. Each version's pages have their hashes here, so that edit fails. An
 * edit that changes nothing you agree to keeps the version: its hash joins
 * that version's list. */

import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TERMS_VERSION } from "@/terms";

/** The SHA-256 of each `app/public/terms.html` at each terms version. */
const HASHES: Record<number, readonly string[]> = {
  1: ["79127d776798d26861a0a7e5cab3c5ab5140577c5f89956a23198ea3888b53ac"],
  2: [
    "3b270ecab31e34fe1ed7d7d1562b16f159b9d7400aa176e64c685e4967d8dbee",
    // The privacy section moves to privacy.html.
    "92ca816e25c6e2cda55798a45a23fabe652ad2e45e8f7bd28676fb833f12fb96",
  ],
};

describe("the terms", () => {
  it("raise TERMS_VERSION with each change to terms.html", () => {
    const page = readFileSync(fileURLToPath(new URL("../../public/terms.html", import.meta.url)));
    const hash = createHash("sha256").update(page).digest("hex");
    expect(hash, `terms.html changed: raise TERMS_VERSION in app/src/terms.ts and add ${TERMS_VERSION + 1}: ["${hash}"] here, or add "${hash}" to ${TERMS_VERSION} when nothing you agree to changed`).toBeOneOf(HASHES[TERMS_VERSION] ?? []);
  });
});
