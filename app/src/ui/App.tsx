/* The page. It holds what is loaded and the settings it is read with, works
 * out the curve and its analysis, and hands both to the cards that show them.
 *
 * Nothing loaded and no NanoVNA connected shows the landing. Anything else
 * shows the page: the steps down the side, the photo, the chart and the
 * tables. The last file and the work done on it are saved, so a refresh
 * picks up where it left off. The warning at the top stays until you agree
 * to the terms.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bandsInRange, type Band, type LicenseClass } from "@/bands";
import { fineCheck, mergeScan } from "@/fine";
import { mappingFor, solveRefs, type Quad } from "@/geometry";
import { detectGrid, type GridResult } from "@/grid";
import { readScreen } from "@/read-screen";
import { DIVISIONS, type SwrScale } from "@/scale-text";
import { openStore } from "@/store";
import { APP_VERSION } from "@/build-info";
import { agree, agreed } from "@/terms";
import { looksLikeScreen } from "@/sweep-text";
import { renormalize } from "@/smith";
import { isTouchstone, parseS11, parseTouchstone } from "@/touchstone";
import { sweepSet, type SweepSet } from "@/sweep-set";
import { traceBest } from "@/trace";
import { toTouchstone, type DeviceInfo, type Scan } from "@/vna";
import { usage, type OpenFailure, type PhotoResult } from "@/usage";
import { AnalyzeCard, CalibrateCard, ExportCard, LoadCard, TraceCard, type ExportPick, type FineChoice, type Keeper, type Mode } from "./Cards";
import { unzip, zip } from "@/zip";
import { AskNumber } from "./AskNumber";
import { Busy } from "./Busy";
import { ChartCard, drawnKept, type Showing } from "./ChartCard";
import { Confirm } from "./Confirm";
import { drawChart } from "./draw-chart";
import { drawSmith, type Zoom } from "./draw-smith";
import { Disclaimer } from "./Disclaimer";
import { DocLink } from "./DocLink";
import { drawPhoto } from "./draw-photo";
import { Flight } from "./Flight";
import { Footer } from "./Footer";
import { Header } from "./Header";
import { Landing } from "./Landing";
import {
  DEFAULT_FIELDS, DEFAULT_PREFS, EMPTY_DOC, analysisOf, bandView, checkAt, curveOf, defaultCorners, isHeif, isKept, keep, keptNumber, loadImage, MAX_KEPT, photoFrom, pickBand, rectOf, sameView, settingsOf, swrOn, viewAround, viewOf,
  type Curve, type Doc, type Fields, type FineSpan, type Kept, type Origin, type Photo, type Picked, type Prefs, type Trace,
} from "./model";
import { PhotoCard } from "./PhotoCard";
import { smithScene, type SmithData } from "./SmithView";
import { applySnapshot, snapshotOf, type Snapshot } from "./session";
import { Switch } from "./Switch";
import { BandTable, PointsTable, dipLines } from "./Tables";
import { useFileDrop } from "./useFileDrop";
import { useVna } from "./useVna";

const PREFS_KEY = "swrfit";
/** The license class lives apart from the other preferences. Only a pick
 *  from the License list writes it, so a visitor who never picks one gets
 *  Technician, the class with the fewest privileges. */
const CLS_KEY = "nanobands-license";
const CLASSES: readonly string[] = ["E", "A", "G", "T"];

/** A file that did not open, as the dialog says it. `keep`: it was to be a
 *  kept sweep, so the dialog offers another for that. `failed`: why, as a
 *  visit count names it. A sweep on the chart already is no failure. */
interface Problem { title: string; text: string; keep?: boolean; failed?: OpenFailure }
const NO_S11: Problem = { title: "Couldn't find S11 data in that file.", text: "NanoBands reads the S11 sweep from a Touchstone .s1p or .s2p file.", failed: "no-s11" };
const NO_IMAGE: Problem = { title: "Couldn't read that image.", text: "The file is damaged, or in a format this browser can't open.", failed: "image" };
const NO_SET = (why: string): Problem => ({ title: "Couldn't find the sweeps in that .zip.", text: `${why} NanoBands opens the All (.zip) that Export saves.`, failed: "no-sweeps" });
const NO_ZIP: Problem = { title: "Couldn't read that .zip.", text: "The file is damaged, or not a .zip.", failed: "zip" };
const SAME = (which: string): Problem => ({ title: "That sweep is on the chart already.", text: `The readings in this file match ${which}.`, keep: true });
/** Only Safari opens a HEIC photo. */
const NO_HEIC: Problem = { title: "This browser can't open HEIC photos.", text: "Open the page in Safari or on the iPhone, or save the photo as a JPEG.", failed: "heic" };


function loadPrefs(): Prefs {
  try {
    const cls = localStorage.getItem(CLS_KEY);
    return {
      ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>),
      cls: cls !== null && CLASSES.includes(cls) ? cls as LicenseClass : DEFAULT_PREFS.cls,
    };
  } catch {
    return DEFAULT_PREFS; // storage blocked: defaults stand
  }
}

function download(name: string, url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
}

const mhz = (hz: number): number => +(hz / 1e6).toFixed(6);

/** Resolves once the browser has painted what React last rendered. */
const nextPaint = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));

/** A photo traced afresh from its corners. At the default sensitivity, a
 *  pale curve mostly missed is traced again at lower ones, and the slider
 *  moves to the one that found the most. */
function traced(d: Doc): Doc {
  if (!d.photo || !d.corners) return d;
  const { trace: t, sens } = traceBest(d.photo.px, mappingFor(d.corners).fwd, d.corners, +d.fields.sens, d.fields.sens === DEFAULT_FIELDS.sens);
  const fields = String(sens) === d.fields.sens ? d.fields : { ...d.fields, sens: String(sens) };
  return { ...d, fields, trace: { kind: "photo", N: t.N, v: t.v, auto: true, edited: false }, retrace: false };
}

/** A doc with the sweep read off the photo filled in, and the SWR scale when
 *  that was read too. */
function withSweep(d: Doc, r: { start: number; stop: number; raw: string; scale?: SwrScale | undefined }): Doc {
  return {
    ...d, fields: { ...d.fields, start: String(+r.start.toFixed(6)), stop: String(+r.stop.toFixed(6)) },
    view: null, sweepTyped: false, ocr: { kind: "read", start: r.start, stop: r.stop, raw: r.raw, ...(r.scale ? { scale: r.scale } : {}) },
  };
}

/** A doc with the SWR scale read off the photo, unless the user typed one.
 *  The axis labels give both ends. Without them, the header's SWR per
 *  division gives the top from the bottom in the field. */
function withScale(d: Doc, sc: SwrScale | null, per: number | null): Doc {
  if (d.fields.top !== DEFAULT_FIELDS.top || d.fields.bot !== DEFAULT_FIELDS.bot) return d;
  if (sc) return { ...d, fields: { ...d.fields, top: String(sc.top), bot: String(sc.bot) } };
  if (per) return { ...d, fields: { ...d.fields, top: String(+(+d.fields.bot + DIVISIONS * per).toFixed(4)) } };
  return d;
}

/** A Touchstone file's readings as a curve, or null when it has none. */
function touchstoneCurve(text: string): Curve | null {
  const { f, s } = parseTouchstone(text);
  return f.length < 2 ? null : { N: f.length, f: Float64Array.from(f), s: Float64Array.from(s) };
}

/** The sweep solved from the frequency references, when there are two. */
function withRefs(d: Doc, refs: Doc["refs"]): Doc {
  const r = solveRefs(refs);
  return { ...d, refs, fields: r ? { ...d.fields, start: String(+r.start.toFixed(4)), stop: String(+r.stop.toFixed(4)) } : d.fields };
}

export function App(): React.ReactElement {
  const [doc, setDoc] = useState<Doc>(EMPTY_DOC);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  /** Whether this browser agreed to the current terms, which closes the warning at the top. */
  const [termsOk, setTermsOk] = useState(agreed);
  /** True while × on the warning asks you to agree to the terms. */
  const [askTerms, setAskTerms] = useState(false);
  const [mode, setMode] = useState<Mode>("idle");
  /** A point clicked for a frequency reference, waiting for its frequency. */
  const [refAt, setRefAt] = useState<number | null>(null);
  const [hoverF, setHoverF] = useState<number | null>(null);
  /** The chart's view while the pointer is over a band's rows in Band segments. */
  /** The band a click in Band segments put on the chart, and the view before it. */
  const picked = useRef<Picked | null>(null);
  /** The name of a photo being opened, while its grid and trace are worked out. */
  const [opening, setOpening] = useState<string | null>(null);
  /** A file that did not open, until the dialog closes. */
  const [problem, showProblem] = useState<Problem | null>(null);
  /** Show the dialog for a file that did not open, and count why. */
  const setProblem = useCallback((p: Problem | null): void => {
    if (p?.failed) usage.openFailed(p.failed);
    showProblem(p);
  }, []);
  // Until the saved session is read back, show neither the landing nor the page.
  const [booting, setBooting] = useState(true);
  const store = useMemo(() => openStore(), []);
  const docRef = useRef(doc), bootingRef = useRef(booting);
  useLayoutEffect(() => { docRef.current = doc; bootingRef.current = booting; });
  const ocrJob = useRef(0), sensTimer = useRef<ReturnType<typeof setTimeout>>(undefined), kRef = useRef(1);
  const chartRef = useRef<HTMLCanvasElement>(null), fileIn = useRef<HTMLInputElement>(null), keepIn = useRef<HTMLInputElement>(null);
  const heroRef = useRef<HTMLDivElement>(null), nameRef = useRef<HTMLSpanElement>(null), subRef = useRef<HTMLSpanElement>(null);

  /* ---------------- What the page shows ---------------- */

  // NanoVNA and file data run from SWR 1 to the scale top chosen on the chart,
  // and every reading is known, so none is clipped at the top.
  const settings = useMemo(() => {
    const s = settingsOf(doc.fields, prefs);
    return doc.source === "image" ? s : { ...s, top: +prefs.scaleTop, bot: 1, clip: false };
  }, [doc.fields, doc.source, prefs]);
  const curve = useMemo(() => curveOf(doc.trace, settings), [doc.trace, settings]);
  const an = useMemo(() => analysisOf(curve, settings), [curve, settings]);
  const map = useMemo(() => (doc.corners ? mappingFor(doc.corners) : null), [doc.corners]);
  const rect = useMemo(() => (doc.straight && doc.photo && doc.corners ? rectOf(doc.photo, doc.corners) : null), [doc.photo, doc.straight, doc.corners]);
  const view = useMemo(() => (doc.photo ? viewOf(doc.photo, map, rect) : null), [doc.photo, map, rect]);
  const swr = useCallback((f: number) => swrOn(curve, f), [curve]);
  const check = useMemo(() => {
    const f = parseFloat(prefs.freq);
    return f > 0 ? checkAt(curve, settings, f) : null;
  }, [curve, settings, prefs.freq]);
  /** Enter pinned the typed frequency, so the chart no longer marks it. A new
   *  frequency marks again. */
  const [probePinned, setProbePinned] = useState(false);
  useEffect(() => setProbePinned(false), [prefs.freq]);
  const probe = check && !probePinned && !doc.manual.includes(check.f) ? check.f : null;
  const sweep = useMemo((): [number, number] | null => (an ? [an.fmin, an.fmax] : null), [an]);

  /* ---------------- Loading ---------------- */

  /** Keep the file for a refresh. A sweep from the NanoVNA says so, and comes
   *  back as the NanoVNA's data rather than as an opened file. */
  const saveFile = useCallback((blob: Blob, name: string, fromVna = false): void => {
    void store.del("session");
    void store.set("file", { blob, name, fromVna });
  }, [store]);

  /** Show Touchstone data. A repeat sweep of the same range keeps the pins and
   *  the zoom. `fine` lists the bands fine sweeps filled in. Says whether the
   *  file had a sweep to show. */
  const showTouchstone = useCallback((text: string, name: string, source: "s1p" | "vna", repeat: boolean, fine: FineSpan[] = [], origin: Origin | null = null): boolean => {
    const { f, s } = parseTouchstone(text);
    if (f.length < 2) { setProblem(NO_S11); return false; }
    setDoc((d) => ({
      ...(repeat ? d : EMPTY_DOC),
      // Kept sweeps stay when a Touchstone sweep replaces another.
      kept: d.source === "vna" || d.source === "s1p" ? d.kept : [],
      origin: source === "vna" ? origin ?? d.origin : null,
      source, fileName: name, s1p: { text, name }, fine, photo: null, corners: null, straight: false, refs: [], grid: null, ocr: null,
      trace: { kind: "data", N: f.length, f: Float64Array.from(f), s: Float64Array.from(s) },
      fields: { ...(repeat ? d.fields : DEFAULT_FIELDS), start: String(+f[0]!.toFixed(4)), stop: String(+f[f.length - 1]!.toFixed(4)) },
    }));
    setMode("idle");
    return true;
  }, [setProblem]);

  /** Read the sweep and the SWR scale off the photo. A newer photo makes the reading moot. */
  const readSweep = useCallback(async (photo: Photo, job: number, grid: GridResult | null): Promise<void> => {
    try {
      const { text, sweep: r, per, scale } = await readScreen(photo, grid);
      if (job !== ocrJob.current) return;
      const result: PhotoResult = !r && !looksLikeScreen(text, grid?.horizontal ?? null) ? "not-screen" : !grid ? "no-grid" : r ? "read" : "no-sweep";
      usage.photoRead(result);
      setDoc((was) => {
        if (was.photo !== photo) return was;
        const d = withScale(was, scale, per), scaleRead = d !== was ? { top: +d.fields.top, bot: +d.fields.bot } : undefined;
        if (!r) return { ...d, ocr: { kind: looksLikeScreen(text, was.grid?.kind === "found" ? was.grid.horizontal : null) ? "none" : "foreign" } };
        return d.sweepTyped ? { ...d, ocr: { kind: "offer", start: r.start, stop: r.stop, raw: r.raw } } : withSweep(d, { ...r, scale: scaleRead });
      });
    } catch {
      if (job !== ocrJob.current) return;
      usage.photoRead("failed");
      setDoc((d) => (d.photo === photo ? { ...d, ocr: { kind: "failed" } } : d));
    }
  }, []);

  /** Open a photo: find its grid, straighten it, trace it, read its sweep.
   *  A saved session is laid over it instead. */
  const openPhoto = useCallback(async (im: HTMLImageElement, name: string, saved?: Partial<Snapshot> | null): Promise<void> => {
    const photo = photoFrom(im);
    const job = ++ocrJob.current;
    let d: Doc = { ...EMPTY_DOC, source: "image", fileName: name, photo, corners: defaultCorners(photo.w, photo.h) };
    setMode("idle");
    if (saved) { setDoc(applySnapshot(d, saved, traced)); return; }
    const g = detectGrid(photo.px);
    d = g
      ? traced({ ...d, corners: g.corners, straight: true, grid: { kind: "found", horizontal: g.horizontal, vertical: g.vertical } })
      : { ...d, grid: { kind: "missing" } };
    setDoc({ ...d, ocr: { kind: "looking" } });
    void readSweep(photo, job, g);
  }, [readSweep]);

  /** Open Export's All (.zip): the latest sweep, as an opened file, and each kept sweep in its place. */
  const openZip = useCallback(async (file: Blob): Promise<void> => {
    let set: SweepSet | string;
    try {
      const dec = new TextDecoder();
      set = sweepSet((await unzip(file)).map((f) => ({ name: f.name, text: dec.decode(f.data) })), MAX_KEPT);
    } catch {
      setProblem(NO_ZIP);
      return;
    }
    if (typeof set === "string") { setProblem(NO_SET(set)); return; }
    const { latest, kept } = set;
    if (!showTouchstone(latest.text, latest.name, "s1p", false)) return;
    usage.fileOpened("zip");
    saveFile(new Blob([latest.text], { type: "text/plain" }), latest.name);
    const back = kept.flatMap((k): Kept[] => {
      const c = touchstoneCurve(k.text);
      return c ? [{ f: c.f, s: c.s, on: true, s1p: { text: k.text, name: k.name.replace(/-kept\d+(\.[^.]+)$/i, "$1") } }] : [];
    });
    setDoc((d) => ({ ...d, kept: back }));
  }, [showTouchstone, saveFile, setProblem]);

  const handleFile = useCallback((file: File): void => {
    const name = file.name || "pasted image";
    if (/\.zip$/i.test(name)) { void openZip(file); return; }
    // A new file starts a new session: keep the file, forget what was done to
    // the last one, all but its kept sweeps. A file that does not open is not
    // kept, so a refresh brings back the last one.
    if (isTouchstone(name)) { void file.text().then((t) => { if (showTouchstone(t, name, "s1p", false)) { usage.fileOpened("s1p"); saveFile(file, name); } }); return; }
    // Decode it first, so a photo the browser cannot open goes straight to
    // the dialog. Then the work holds the page for a moment: show the page
    // and a placeholder for the photo first, then do the work.
    void loadImage(file)
      .then(async (im) => {
        setOpening(name);
        await nextPaint();
        usage.photoOpened();
        try { await openPhoto(im, name); saveFile(file, name); } finally { setOpening(null); }
      })
      .catch(async () => setProblem(await isHeif(file) ? NO_HEIC : NO_IMAGE));
  }, [saveFile, showTouchstone, openPhoto, openZip, setProblem]);

  const over = useFileDrop(handleFile);

  /* ---------------- The NanoVNA ---------------- */

  /** The last sweep of the whole range, and each fine band's latest fine
   *  sweep to fill it in with. A band the NanoVNA no longer keeps goes. */
  const fullScan = useRef<Scan | null>(null);
  const fineScans = useRef(new Map<string, { span: FineSpan; scan: Scan }>());
  /** Show the full sweep with the fine sweeps kept, and keep it for a refresh. */
  const showSweep = (info: DeviceInfo, r: { start: number; stop: number; points: number }, slot: string | null): void => {
    const fines = [...fineScans.current.values()].sort((a, b) => a.span.lo - b.span.lo);
    if (!fullScan.current) return;
    const data = fines.reduce((d, x) => mergeScan(d, x.scan), fullScan.current);
    const spans = fines.map((x) => x.span);
    // A fine sweep keeps the range's name: it is that sweep, filled in.
    const name = `nanovna-${mhz(r.start)}-${mhz(r.stop)}mhz.s1p`, text = toTouchstone(data, info.board);
    const d = docRef.current, repeat = d.source === "vna" && d.s1p?.name === name;
    const blob = new Blob([text], { type: "text/plain" });
    if (repeat) void store.set("file", { blob, name, fromVna: true });
    else saveFile(blob, name, true);
    showTouchstone(text, name, "vna", repeat, spans,
      { board: info.board, version: info.version, slot, start: r.start, stop: r.stop, points: r.points, at: Date.now() });
  };
  const vna = useVna((pass, info, r, slot) => {
    if (pass.full) fullScan.current = pass.full;
    for (const { fine, scan } of pass.fines) fineScans.current.set(fine.band, { span: { band: fine.band, lo: fine.start / 1e6, hi: fine.stop / 1e6 }, scan });
    for (const band of fineScans.current.keys()) if (!pass.bands.some((b) => b.band === band)) fineScans.current.delete(band);
    showSweep(info, r, slot);
  });
  /** ×: drop the fine sweeps from the page at once, then sweep the whole range. */
  const clearFine = (): void => {
    fineScans.current.clear();
    if (vna.device && vna.range) showSweep(vna.device.info, vna.range, docRef.current.origin?.slot ?? null);
    void vna.setFine(null);
  };
  /** The Keep row in the NanoVNA panel: Keep, and dropping kept sweeps. */
  /** Whether the chart shows a Touchstone sweep, the NanoVNA's or a file's: one that can have kept sweeps. */
  const touchstone = doc.source === "vna" || doc.source === "s1p";
  const keeper: Keeper | undefined = touchstone ? {
    kept: doc.kept, same: curve ? doc.kept.findIndex((k) => isKept([k], curve)) : -1, canKeep: !!curve && !isKept(doc.kept, curve),
    onKeep: doc.source === "vna" ? () => {
      if (!curve || isKept(docRef.current.kept, curve)) return;
      usage.sweepKept();
      setDoc((d) => ({ ...d, kept: keep(d.kept, curve, d.s1p) }));
    } : undefined,
    onDrop: (i) => setDoc((d) => ({ ...d, kept: d.kept.filter((_, j) => j !== i) })),
    onClear: () => setDoc((d) => ({ ...d, kept: [] })),
  } : undefined;
  /** Whether the chart shows the sweep itself. A pill hides it while sweeps are kept; with none kept, it shows. */
  const [curveOn, setCurveOn] = useState(true);
  const showing: Showing | null = touchstone && doc.kept.length ? {
    kept: doc.kept, same: curve ? doc.kept.findIndex((k) => isKept([k], curve)) : -1, curveName: vna.live ? "Live" : "Latest", curveOn, dipPath: prefs.dipPath,
    onCurve: setCurveOn,
    onToggle: (i) => setDoc((d) => ({ ...d, kept: d.kept.map((k, j) => (j === i ? { ...k, on: !k.on } : k)) })),
    onDipPath: (on) => setPrefs((p) => ({ ...p, dipPath: on })),
  } : null;
  useEffect(() => { if (!doc.kept.length) setCurveOn(true); }, [doc.kept.length]);
  /** S11 of the sweep and the kept sweeps, for the Smith chart. A photo has none. */
  const latestS11 = useMemo(() => (touchstone && doc.s1p ? parseS11(doc.s1p.text) : null), [touchstone, doc.s1p]);
  const keptTexts = doc.kept.map((k) => k.s1p?.text ?? "").join("\0");
  // Parsed again only when a kept sweep comes or goes, not when its pill shows or hides it.
  const keptS11 = useMemo(() => doc.kept.map((k) => (k.s1p ? parseS11(k.s1p.text) : null)), [keptTexts]);
  // A kept sweep measured against another reference impedance is drawn on the latest sweep's grid.
  const smith: SmithData | null = latestS11 && latestS11.f.length >= 2
    ? { latest: latestS11, kept: keptS11.map((k) => (k ? renormalize(k, latestS11.z0) : null)) } : null;
  /** How far the Smith chart is zoomed in, here so Chart (.png) saves it as it shows. */
  const [smithZoom, setSmithZoom] = useState<Zoom | null>(null);
  /** Add a Touchstone file as a kept sweep, unless its readings match the sweep or a kept one. */
  const addKept = (file: File): void => {
    void file.text().then((text) => {
      const c = touchstoneCurve(text), d = docRef.current, now = curveOf(d.trace, settings);
      if (!c) { setProblem({ ...NO_S11, keep: true }); return; }
      if (now && isKept([{ f: now.f, s: now.s, on: true }], c)) { setProblem(SAME("the latest sweep")); return; }
      const i = d.kept.findIndex((k) => isKept([k], c));
      if (i >= 0) { setProblem(SAME(`kept sweep ${keptNumber(d.kept, i)}`)); return; }
      usage.keptFileAdded();
      setDoc((x) => ({ ...x, kept: keep(x.kept, c, { text, name: file.name }) }));
    });
  };

  /* ---------------- The saved session ---------------- */

  const clear = (): void => {
    usage.cleared();
    ocrJob.current++; // a reading still in flight lands nowhere
    vna.setLive(false);
    setDoc(EMPTY_DOC);
    setMode("idle");
    setHoverF(null);
    void store.del("file");
    void store.del("session");
    if (fileIn.current) fileIn.current.value = "";
  };

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const f = await store.get<{ blob: Blob; name: string; fromVna?: boolean }>("file");
        if (!f || !live) return;
        const sv = await store.get<Snapshot>("session");
        if (isTouchstone(f.name)) {
          // A sweep saved before the flag existed has the name the page gives a sweep.
          const fromVna = f.fromVna ?? /^nanovna-[\d.]+-[\d.]+mhz\.s1p$/.test(f.name);
          showTouchstone(await f.blob.text(), f.name, fromVna ? "vna" : "s1p", false);
          if (sv) setDoc((d) => applySnapshot(d, sv, traced));
        } else await openPhoto(await loadImage(f.blob), f.name, sv ?? null);
      } catch {
        setDoc(EMPTY_DOC);
      } finally {
        if (live) setBooting(false);
      }
    })();
    return () => { live = false; };
  }, [store, showTouchstone, openPhoto]);

  /** What the page shows, for the visit counts. Each page counts once per load. */
  const landing = !doc.source && !vna.device && !opening;
  const isSmith = !!smith && prefs.chart === "smith" && !!an;
  useEffect(() => {
    if (booting) return;
    if (landing) usage.page("landing");
    else if (doc.source) usage.page(doc.source === "image" ? "photo" : doc.source === "s1p" ? "file" : "nanovna");
    if (isSmith) usage.page("smith");
  }, [booting, landing, doc.source, isSmith]);

  useEffect(() => {
    if (booting || !doc.source) return;
    const t = setTimeout(() => void store.set("session", snapshotOf(doc)), 400);
    return () => clearTimeout(t);
  }, [doc, booting, store]);

  useEffect(() => {
    const save = (): void => { if (docRef.current.source && !bootingRef.current) void store.set("session", snapshotOf(docRef.current)); };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [store]);

  // Preferences outlive a file: they survive Clear and apply to the next one.
  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, cls: undefined })); } catch { /* storage blocked: not remembered */ }
  }, [prefs]);

  /* ---------------- Editing ---------------- */

  const onField = (k: keyof Fields, v: string): void =>
    setDoc((d) => ({ ...d, fields: { ...d.fields, [k]: v }, ...(k === "start" || k === "stop" ? { view: null, sweepTyped: true } : {}) }));

  const onSens = (v: string): void => {
    onField("sens", v);
    clearTimeout(sensTimer.current);
    sensTimer.current = setTimeout(() => setDoc((d) => (d.trace?.kind === "photo" && d.trace.auto && !d.trace.edited ? traced(d) : d)), 150);
  };

  const onDetectGrid = (): void => {
    const photo = docRef.current.photo;
    if (!photo) return;
    const g = detectGrid(photo.px);
    setDoc((d) => {
      if (!g) return { ...d, grid: { kind: "missing" } };
      const n: Doc = { ...d, corners: g.corners, grid: { kind: "found", horizontal: g.horizontal, vertical: g.vertical } };
      const t = n.trace;
      return !t || (t.kind === "photo" && t.auto && !t.edited) ? traced(n) : { ...n, retrace: true };
    });
  };

  // Edit corners and Straighten. It works on the photo, so it opens the photo if it was collapsed.
  const onStraight = (): void => setDoc((d) => ({ ...d, straight: !d.straight, collapsed: false }));

  const setCollapsed = (c: boolean): void => {
    setDoc((d) => ({ ...d, collapsed: c }));
    if (c) { setMode("idle"); setHoverF(null); }
  };
  // Both work on the photo, so they bring it back if it was collapsed.
  const toggleMode = (m: Mode): void => {
    if (doc.collapsed) setCollapsed(false);
    setMode((cur) => (cur === m ? "idle" : m));
  };

  /** A corner drag ended: the new corners, and the trace again for them. */
  const onCorners = (q: Quad): void => {
    usage.photoFixed("corners");
    setDoc((d) => {
      const n: Doc = { ...d, corners: q };
      return n.trace?.kind !== "photo" ? n : n.trace.auto && !n.trace.edited ? traced(n) : { ...n, retrace: true };
    });
  };

  const penLast = useRef<[number, number] | null>(null);
  /** Each pen stroke: the trace before it, and the trace it left. */
  const strokes = useRef<{ before: Trace | null; after: Trace | null }[]>([]);
  const [, setStrokeCount] = useState(0);
  /** A pen stroke reached (x, y) in view pixels. `erase` wipes the trace along it instead of drawing. */
  const onPen = (x: number, y: number, start: boolean, erase = false): void => {
    const d = docRef.current;
    if (!view || d.source !== "image") return;
    if (start) {
      usage.photoFixed("pen");
      penLast.current = null;
      strokes.current.push({ before: d.trace, after: d.trace });
      setStrokeCount(strokes.current.length);
    }
    if (erase && d.trace?.kind !== "photo") return;
    const t = d.trace?.kind === "photo" ? d.trace : { kind: "photo" as const, N: 1200, v: new Float32Array(1200).fill(NaN), auto: false, edited: true };
    const [u, v0] = view.vb(x, y), v = Math.max(0, Math.min(1, v0)), i = Math.floor(u * t.N);
    if (i < 0 || i >= t.N) { penLast.current = null; return; }
    const tv = t.v.slice();
    const last = penLast.current;
    if (last) {
      const [i0, w0] = last, a = Math.min(i0, i), b = Math.max(i0, i);
      for (let j = a; j <= b; j++) tv[j] = erase ? NaN : i === i0 ? v : w0 + ((v - w0) * (j - i0)) / (i - i0);
    } else tv[i] = erase ? NaN : v;
    penLast.current = [i, v];
    const next: Trace = { ...t, v: tv, edited: true };
    const top = strokes.current.at(-1);
    if (top) top.after = next;
    // The next move builds on this one at once: a fast stroke can bring several
    // moves before the page draws again and docRef catches up.
    docRef.current = { ...d, trace: next };
    setDoc((cur) => ({ ...cur, trace: next }));
  };
  // Undo takes back the last stroke only while the trace is still the one it
  // left: an auto-trace or an erase since then makes the strokes moot.
  const lastStroke = strokes.current.at(-1);
  const canUndo = !!lastStroke && lastStroke.after === doc.trace;
  // Every pen mark gone: an auto-trace is traced again, a hand-drawn one erased.
  const canClear = doc.trace?.kind === "photo" && doc.trace.edited;
  const onClearMarks = (): void => {
    strokes.current = [];
    setStrokeCount(0);
    setDoc((d) => (d.trace?.kind !== "photo" ? d : d.trace.auto ? traced(d) : { ...d, trace: null }));
  };
  const onUndo = (): void => {
    const top = strokes.current.pop();
    if (top && top.after === docRef.current.trace) setDoc((d) => ({ ...d, trace: top.before }));
    else strokes.current = [];
    setStrokeCount(strokes.current.length);
  };

  const onRef = (x: number, y: number): void => {
    if (!view) return;
    setRefAt(view.vb(x, y)[0]);
    setMode("idle");
  };

  const onPref = useCallback(<K extends keyof Prefs>(k: K, v: Prefs[K]): void => {
    if (k === "cls") try { localStorage.setItem(CLS_KEY, v as LicenseClass); } catch { /* storage blocked: not remembered */ }
    setPrefs((p) => ({ ...p, [k]: v }));
  }, []);
  const onRemovePin = useCallback((f: number): void => setDoc((d) => ({ ...d, manual: d.manual.filter((m) => m !== f) })), []);

  const onTogglePin = (f: number, tol: number): void => {
    if (f === probe) setProbePinned(true);
    setDoc((d) => {
      const hit = d.manual.findIndex((m) => Math.abs(m - f) < tol);
      if (hit >= 0) return { ...d, manual: d.manual.filter((_, j) => j !== hit) };
      return Number.isNaN(swrOn(curve, f)) ? d : { ...d, manual: [...d.manual, f] };
    });
  };

  const onPinFreq = useCallback((): void => {
    const f = parseFloat(prefs.freq);
    if (!(f > 0) || Number.isNaN(swrOn(curve, f))) return;
    setDoc((d) => (d.manual.includes(f) ? d : { ...d, manual: [...d.manual, f] }));
    setProbePinned(true);
  }, [prefs.freq, curve]);

  const onViewFreq = useCallback((): void => {
    const f = parseFloat(prefs.freq);
    if (!an || !(f > 0)) return;
    setDoc((d) => ({ ...d, view: viewAround(an, f) }));
    chartRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [prefs.freq, an]);

  const onPickBand = useCallback((b: Band): void => {
    if (!an) return;
    const r = pickBand(doc.view, picked.current, bandView(an, b));
    picked.current = r.picked;
    setDoc((d) => ({ ...d, view: r.view }));
  }, [an, doc.view]);

  /* ---------------- Exports ---------------- */

  const photoScene = view && doc.corners
    ? { view, corners: doc.corners, settings, an, trace: doc.trace, curve, refs: doc.refs, manual: doc.manual, hoverF }
    : null;

  const exportPhoto = (): void => {
    if (!photoScene) return;
    const c = document.createElement("canvas");
    c.width = photoScene.view.w;
    c.height = photoScene.view.h;
    drawPhoto(c.getContext("2d")!, 1 / kRef.current, { ...photoScene, dragCorner: -1 }, true);
    usage.exported("photo", false);
    download("swr-overlay.png", c.toDataURL("image/png"));
  };
  const exportChart = (): void => {
    if (isSmith && smith && an) {
      const S = 600, c = document.createElement("canvas");
      c.width = S * 2;
      c.height = S * 2;
      drawSmith(c.getContext("2d")!, S, S, 2, smithScene(smith, curve, showing, settings, doc.view ?? [an.fmin, an.fmax], doc.manual, null, null, doc.source === "image" ? null : prefs.readings, smithZoom));
      usage.exported("smith", false);
      download("smith-chart.png", c.toDataURL("image/png"));
      return;
    }
    const cv = chartRef.current;
    if (!cv) return;
    const W = cv.clientWidth, H = cv.clientHeight, c = document.createElement("canvas");
    c.width = W * 2;
    c.height = H * 2;
    drawChart(c.getContext("2d")!, W, H, 2, { settings, an, curve, range: an ? doc.view ?? [an.fmin, an.fmax] : null, manual: doc.manual, hoverF: null, drag: null, fine: doc.fine, readings: doc.source === "image" ? null : prefs.readings,
      kept: drawnKept(showing), dipPath: !!showing?.dipPath, hideCurve: !!showing && !showing.curveOn, curveName: showing?.curveName ?? "Latest" });
    usage.exported("chart", false);
    download("swr-chart.png", c.toDataURL("image/png"));
  };
  /** The kept sweeps, newest first, with their numbers. */
  const keptByNumber = doc.kept.map((k, i) => ({ k, n: keptNumber(doc.kept, i) })).reverse();
  /** Save one file as it is, or several, or All, as a .zip. */
  const save = (what: "csv" | "s1p", files: { name: string; text: string }[], zipName: string, pick: ExportPick): void => {
    const one = files.length === 1 && pick !== "all" ? files[0] : undefined;
    const enc = new TextEncoder();
    if (files.length) usage.exported(what, !one);
    if (one) download(one.name, URL.createObjectURL(new Blob([one.text], { type: "text/plain" })));
    else if (files.length) download(zipName, URL.createObjectURL(zip(files.map((f) => ({ name: f.name, data: enc.encode(f.text) })))));
  };
  /** Which of the sweep and the kept sweeps a pick takes. */
  const takes = (pick: ExportPick, n: number | "latest"): boolean => pick === "all" || pick === n;
  const csvOf = (f: Float64Array, s: Float64Array): string => {
    let csv = "freq_mhz,swr\n";
    for (let i = 0; i < f.length; i++) if (!Number.isNaN(s[i]) && !Number.isNaN(f[i])) csv += `${f[i]!.toFixed(6)},${s[i]!.toFixed(3)}\n`;
    return csv;
  };
  const exportCsv = (pick: ExportPick): void => {
    if (!curve) return;
    save("csv", [
      ...(takes(pick, "latest") ? [{ name: "swr-trace.csv", text: csvOf(curve.f, curve.s) }] : []),
      ...keptByNumber.filter(({ n }) => takes(pick, n)).map(({ k, n }) => ({ name: `swr-trace-kept${n}.csv`, text: csvOf(k.f, k.s) })),
    ], "swr-traces.zip", pick);
  };
  const s1p = doc.s1p;
  const stem = (name: string): string => name.replace(/\.s1p$/i, "");
  const exportS1p = s1p ? (pick: ExportPick): void => save("s1p", [
    ...(takes(pick, "latest") ? [s1p] : []),
    ...keptByNumber.flatMap(({ k, n }) => (takes(pick, n) && k.s1p ? [{ name: `${stem(k.s1p.name)}-kept${n}.s1p`, text: k.s1p.text }] : [])),
  ], `${stem(s1p.name)}-sweeps.zip`, pick) : null;

  /* ---------------- Layout ---------------- */

  let resNote = "";
  if (an && curve) {
    const res = ((an.fmax - an.fmin) / curve.N) * 1000;
    resNote = doc.source === "image"
      ? `Traced resolution ≈ ${res < 10 ? res.toFixed(1) : Math.round(res)} kHz per point`
      : `${curve.N} points from ${doc.source === "vna" ? "the NanoVNA" : "file"}`;
  }
  // The bands in the NanoVNA's range for + Band: each one's fine sweep, or why it has none.
  const r = vna.range;
  const fineChoices: FineChoice[] = doc.source === "vna" && r && curve
    ? bandsInRange(r.start / 1e6, r.stop / 1e6).flatMap((b): FineChoice[] => {
      const c = fineCheck(r, b);
      if (c === "outside") return [];
      const why = c === "coarse" ? "calibration too coarse" : c === "close" ? "already swept closely" : null;
      return [{ band: b.name, fine: typeof c === "string" ? null : c, why, swept: doc.fine.some((f) => f.band === b.name) }];
    })
    : [];
  // The band the chart shows, as + 40m in the Fine row, when it can have a fine sweep and has none yet.
  const viewBand = an && doc.view ? bandsInRange(an.fmin, an.fmax).find((b) => sameView(bandView(an, b), doc.view)) : undefined;
  const fineSuggest = fineChoices.find((c) => c.band === viewBand?.name && c.fine && !c.swept) ?? null;
  /** Fine-sweep a band, and show it on the chart. */
  const onFine = (c: FineChoice): void => {
    const b = bandsInRange(0, 1e6).find((x) => x.name === c.band);
    if (an && b) setDoc((d) => ({ ...d, view: bandView(an, b) }));
    if (!c.fine) return;
    usage.fine(false);
    void vna.setFine(c.fine);
  };
  /** All bands: fine-sweep each band that can have one, and show the full sweep. */
  const onFineAll = (): void => {
    const list = fineChoices.flatMap((c) => (c.fine ? [c.fine] : []));
    setDoc((d) => ({ ...d, view: null }));
    if (list.length) usage.fine(true);
    void vna.fineAll(list);
  };

  /** The photo does not look like a NanoVNA screen, and the user has not said to use it anyway. */
  const foreign = doc.source === "image" && doc.ocr?.kind === "foreign";
  /** What the page waits on, for the veil over it. Live sweeps leave the page free. */
  const waiting = vna.waiting ?? (opening ? `Opening ${opening}` : null);

  // The file input and the question sit outside the page, which takes no
  // input while the question is open.
  return (
    <>
      <input type="file" id="file" ref={fileIn} accept="image/*,.heic,.heif,.s1p,.s2p,.txt,.zip" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }} />
      <input type="file" id="keepFile" ref={keepIn} accept=".s1p,.s2p,.txt" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) addKept(f); e.target.value = ""; }} />
      {refAt !== null && (
        <AskNumber title="Frequency at this point" label="Frequency" unit="MHz" action="Add"
          onAnswer={(f) => { usage.photoFixed("reference"); setDoc((d) => withRefs(d, [...d.refs, { u: refAt, f }])); setRefAt(null); }}
          onCancel={() => setRefAt(null)} />
      )}
      {foreign && (
        <Confirm title="This doesn't look like a NanoVNA screen." action="Choose another photo" cancel="Use it anyway" must
          onConfirm={() => fileIn.current?.click()}
          onCancel={() => setDoc((d) => (d.ocr?.kind === "foreign" ? { ...d, ocr: { kind: "none" } } : d))}>
          <p>NanoBands reads photos of a NanoVNA's SWR sweep. No grid or screen text was found in this image.</p>
        </Confirm>
      )}
      {problem && (
        <Confirm title={problem.title} action="Choose another file" cancel="Close"
          onConfirm={() => { setProblem(null); (problem.keep ? keepIn : fileIn).current?.click(); }}
          onCancel={() => setProblem(null)}>
          <p>{problem.text}</p>
        </Confirm>
      )}
      {askTerms && (
        <Confirm title="Agree to the terms?" action="I agree"
          onConfirm={() => { agree(APP_VERSION); usage.termsAgreed(); setTermsOk(true); setAskTerms(false); }}
          onCancel={() => setAskTerms(false)}>
          <p>To close this warning, agree to the NanoBands <DocLink doc="terms.html">terms of use</DocLink>. You check each result before you transmit, at your own risk.</p>
        </Confirm>
      )}
      {waiting && <Busy text={waiting} detail={vna.progress && !vna.live ? `${vna.progress.band ?? "Full"} · ${vna.progress.at} of ${vna.progress.of}` : null} />}
      <div className={"app" + (booting ? " booting" : "") + (landing ? " no-data" : "")} inert={foreign || !!problem || !!waiting || askTerms}>
        <Flight landing={landing} hero={heroRef} name={nameRef} sub={subRef}>
          <Header nameRef={nameRef} subRef={subRef} onClear={doc.source ? clear : null} />
          {!landing && doc.source && !termsOk && <div className="page-top"><Disclaimer source={doc.source} id="disclaimer" onClose={() => setAskTerms(true)} /></div>}
          {landing ? (
            <Landing heroRef={heroRef} onConnect={() => void vna.connect()} connecting={vna.connecting} unsupported={vna.unsupported} note={vna.note} onOpen={() => fileIn.current?.click()} />
          ) : (
            <div className="wrap">
              <aside>
                <LoadCard source={doc.source} fileName={doc.fileName} over={over} onBrowse={() => fileIn.current?.click()} vna={vna} fine={doc.fine} onClearFine={clearFine}
                  choices={fineChoices} suggest={fineSuggest} onFine={doc.source === "vna" ? onFine : undefined}
                  onFineAll={doc.source === "vna" ? onFineAll : undefined} keeper={keeper} origin={doc.origin}
                  onAddKept={touchstone ? () => keepIn.current?.click() : undefined} />
                {doc.source === "image" && (
                  <>
                    <CalibrateCard fields={doc.fields} onField={onField} grid={doc.grid} ocr={doc.ocr} straight={doc.straight} onStraight={onStraight}
                      onUseOcr={() => setDoc((d) => (d.ocr?.kind === "offer" ? withSweep(d, d.ocr) : d))}
                      onDetectGrid={onDetectGrid} mode={mode} onRefMode={() => toggleMode("ref")}
                      refs={doc.refs} onRemoveRef={(j) => setDoc((d) => withRefs(d, d.refs.filter((_, i) => i !== j)))} />
                    <TraceCard trace={doc.trace?.kind === "photo" ? doc.trace : null} mode={mode} onAutoTrace={() => setDoc(traced)} onPen={() => toggleMode("pen")}
                      onErase={() => setDoc((d) => ({ ...d, trace: null }))} sens={doc.fields.sens} onSens={onSens} retrace={doc.retrace} />
                  </>
                )}
                <AnalyzeCard prefs={prefs} onPref={onPref} onPin={onPinFreq} onView={onViewFreq} check={check} sweep={sweep} thr={settings.thr} top={settings.top} />
                <ExportCard onPhoto={photoScene ? exportPhoto : null} onChart={an ? exportChart : null} onCsv={an ? exportCsv : null} onS1p={exportS1p}
                  kept={touchstone ? keptByNumber.map(({ k, n }) => ({ n, s1p: !!k.s1p })) : []} />            </aside>
              <main>
                {opening ? (
                  <div className="card" id="opening">
                    <h2>Photo</h2>
                    <p className="empty">Opening {opening}…</p>
                  </div>
                ) : photoScene && (
                  <PhotoCard scene={photoScene} kRef={kRef} collapsed={doc.collapsed} onCollapse={() => setCollapsed(!doc.collapsed)}
                    onStraight={onStraight} mode={mode} onPenMode={() => toggleMode("pen")} onUndo={onUndo} canUndo={canUndo} onClearMarks={onClearMarks} canClear={canClear}
                    onCorners={onCorners} onPen={onPen} onRef={onRef} onHover={setHoverF} bare={foreign} />
                )}
                <ChartCard canvasRef={chartRef} an={an} curve={curve} settings={settings} view={doc.view} onView={(v) => setDoc((d) => ({ ...d, view: v }))}
                  manual={doc.manual} probe={probe} onTogglePin={onTogglePin} hoverF={hoverF} onHover={setHoverF} resNote={resNote}
                  live={vna.live ? (vna.focus && vna.focus !== "all" ? vna.focus.band : "") : null}
                  readings={doc.source === "image" ? null : prefs.readings} onReadings={(v) => onPref("readings", v)}
                  scaleTop={doc.source === "image" ? null : prefs.scaleTop} onScaleTop={(v) => onPref("scaleTop", v)}
                  fine={doc.fine} showing={showing} smith={smith} chart={prefs.chart} onChart={(v) => onPref("chart", v)}
                  smithZoom={smithZoom} onSmithZoom={setSmithZoom} />
                <div className="card" id="bandCard">
                  <h2>Band segments
                    <span style={{ flex: 1 }}></span>
                    <Switch id="bandsShown" label="Bands shown" value={prefs.bands} onChange={(v) => onPref("bands", v)}
                      options={[{ value: "all", label: "All" }, { value: "usable", label: "Usable" }]} />
                  </h2>
                  <div id="bandTable"><BandTable an={an} settings={settings} shown={prefs.bands} view={doc.view} lines={dipLines(curve, showing)} onPick={onPickBand} /></div>
                  <p className="hint">US privileges per 47 CFR §97.301/305, checked against the ARRL frequency-allocations chart. 60 m is four 2.8 kHz channels plus the 5351.5–5366.5 kHz segment (USB/CW/data). Power limits and new rule changes aren't modeled, so check the current ARRL chart before you transmit.</p>
                </div>
                <div className={"card" + (prefs.points ? "" : " collapsed")} id="ptCard">
                  <h2>Key points <span id="ptCount">{an ? `· ${an.crossings.length + an.extrema.length + doc.manual.length}` : ""}</span>
                    <span style={{ flex: 1 }}></span>
                    <button id="ptToggle" className="small" onClick={() => onPref("points", !prefs.points)}>{prefs.points ? "Collapse" : "Expand"}</button>
                  </h2>
                  <div id="ptTable" hidden={!prefs.points}>
                    <PointsTable an={an} settings={settings} manual={doc.manual} swr={swr}
                      onRemove={onRemovePin} />
                  </div>
                </div>
              </main>
            </div>
          )}
          <Footer />
        </Flight>
        {over && <div id="dropping" aria-hidden="true"><p>Drop a photo or .s1p file to open it</p></div>}
      </div>
    </>
  );
}
