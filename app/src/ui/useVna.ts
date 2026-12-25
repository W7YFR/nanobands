/* A NanoVNA over Web Serial: connect, sweep once, sweep live, recall a slot,
 * read what the slots hold.
 *
 * The device sweeps the range it is set to, so its calibration applies as
 * stored. A fine sweep scans one band of that range instead, at the same
 * point count. The fine bands stay until they are cleared or the range
 * changes. Sweep and Live scan the focus: one fine band, or with All, the
 * whole range and then each fine band. That is a pass. A pass goes to
 * `onSweep` once, when its last scan is in, so the page paints it at once.
 * A scan pauses the device's own sweep, so each pass ends with `resume`.
 * Live resumes once, when it stops. Any change to the device, its range,
 * the fine bands or the focus drops a pass in flight. The device and its
 * range live in refs as well as state: the live loop and a pass in flight
 * read them after awaits, when the render that started them is stale.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { NanoVNA, VnaError, type DeviceInfo, type Range, type Scan } from "@/vna";
import type { Fine } from "@/fine";
import { commandMs } from "@/shell";
import { loadSlots, readSlots as readAll, slotLabel, slotOf, storeSlots, type Slot } from "@/slots";
import { connectPort, serialApi, type SerialLike } from "@/vna-serial";
import { usage } from "@/usage";

/** One pass: the whole range's scan if it had one, each fine band's scan,
 *  and the fine bands kept after it. */
export interface Pass {
  full: Scan | null;
  fines: { fine: Fine; scan: Scan }[];
  bands: readonly Fine[];
}

/** What Sweep and Live scan: one fine band, all of the pass, or the whole range alone. */
export type Focus = Fine | "all" | null;

export interface Vna {
  /** Why live sweeps are unavailable in this browser, or "" when they are. */
  unsupported: string;
  device: NanoVNA | null;
  range: Range | null;
  live: boolean;
  /** The last error, for the page to show. */
  note: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sweep(): Promise<void>;
  setLive(on: boolean): void;
  recall(slot: number): Promise<void>;
  /** What each slot holds, from the last Read, or null before one. */
  slots: Slot[] | null;
  /** The slot the device is on, when it is known. */
  slot: number | null;
  /** True while Read recalls the slots. */
  reading: boolean;
  /** Recall each slot, note what it holds, and go back to the starting slot. */
  readSlots(): Promise<void>;
  /** Run a line typed in the Shell window and return what the device printed. */
  command(line: string): Promise<string[]>;
  /** Read the device's range again, and sweep when the shell changed it. */
  reread(): Promise<void>;
  /** The fine bands, low to high. */
  bands: readonly Fine[];
  /** What Sweep and Live scan. */
  focus: Focus;
  /** Add a fine band and make it the focus, or with null drop the fine bands. Then sweep. */
  setFine(f: Fine | null): Promise<void>;
  /** Add fine bands, make All the focus, and sweep. */
  fineAll(list: readonly Fine[]): Promise<void>;
  /** Make All the focus, and sweep. */
  setAll(): Promise<void>;
  /** The scan a pass of more than one is on: its band, or null for the whole
   *  range, and its place in the pass. Null between passes. */
  progress: { band: string | null; at: number; of: number } | null;
  /** True from the port's opening to the first sweep. */
  connecting: boolean;
  /** What the page waits on while the device works, such as `Reading the slots ·
   *  2 of 7`, or null. Live sweeps wait on nothing: Hold stays at hand. */
  waiting: string | null;
  /** The calibration terms the device reports, such as `load isoln Es Er Et
   *  cal'ed`, or null before they are read. */
  cal: string[] | null;
}

const log = (line: unknown): void => console.info("[NanoVNA]", line);

/** The note when the NanoVNA goes away. */
export const GONE = "The NanoVNA was unplugged or turned off.";

/** `onSweep` gets each pass, the device, its range, and its slot as the Calibration menu names it, or null as set. */
export function useVna(onSweep: (pass: Pass, info: DeviceInfo, range: Range, slot: string | null) => void): Vna {
  const [serial, setSerial] = useState<SerialLike | string>(() => serialApi());
  const [device, setDevice] = useState<NanoVNA | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [live, setLiveState] = useState(false);
  const [note, setNote] = useState("");
  const [slots, setSlotsState] = useState<Slot[] | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [bands, setBandsState] = useState<readonly Fine[]>([]);
  const [focus, setFocusState] = useState<Focus>(null);
  const [cal, setCal] = useState<string[] | null>(null);
  const [progress, setProgress] = useState<Vna["progress"]>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const bandsRef = useRef<readonly Fine[]>([]), focusRef = useRef<Focus>(null);
  /** Counts the changes that drop a pass in flight. */
  const gen = useRef(0);
  const keepFine = (b: readonly Fine[], f: Focus): void => {
    gen.current++;
    bandsRef.current = b; focusRef.current = f;
    setBandsState(b); setFocusState(f);
  };
  const dropFine = (): void => keepFine([], null);
  const slotList = useRef<Slot[] | null>(null);
  const setSlots = (s: Slot[] | null): void => { slotList.current = s; setSlotsState(s); };
  const dev = useRef<NanoVNA | null>(null), rng = useRef<Range | null>(null), liveOn = useRef(false), busy = useRef(false);
  const sink = useRef(onSweep), slotNow = useRef<number | null>(null);
  useLayoutEffect(() => { sink.current = onSweep; slotNow.current = slot; });

  // `make dev` at ?fake: a stand-in NanoVNA, for work without the device.
  useEffect(() => {
    if (!import.meta.env.DEV || !new URLSearchParams(location.search).has("fake")) return;
    void import("@/vna-fake").then(({ FakeNanoVNA }) => {
      const fake = new FakeNanoVNA({ noise: 0.004 });
      // The console can pull its cable: fakeNanoVNA.unplug().
      (window as { fakeNanoVNA?: unknown }).fakeNanoVNA = fake;
      setSerial(fake.serial());
    });
  }, []);

  // A browser with no Web Serial counts once.
  const noSerial = typeof serial === "string";
  useEffect(() => { if (noSerial) usage.noWebSerial(); }, [noSerial]);

  const stopLive = (): void => { liveOn.current = false; setLiveState(false); };

  const disconnect = useCallback(async (): Promise<void> => {
    stopLive();
    const d = dev.current;
    dev.current = rng.current = null;
    setDevice(null);
    setRange(null);
    setSlots(null);
    setSlot(null);
    setCal(null);
    dropFine();
    await d?.resume().catch(() => undefined);
    await d?.close();
  }, []);

  const fail = useCallback((e: unknown): void => {
    console.error("[NanoVNA]", e);
    stopLive();
    if (dev.current && e instanceof VnaError && e.closed) usage.vnaUnplugged();
    const closed = !(e instanceof VnaError) || e.closed;
    setNote(e instanceof VnaError && e.closed ? GONE : e instanceof Error ? e.message : String(e));
    if (closed) void disconnect();
  }, [disconnect]);

  /** Sweep one pass and hand it on. Live passes `hold` to leave the device
   *  paused until it stops. The caller clears `progress` after it. */
  const sweepOnce = useCallback(async (hold = false): Promise<void> => {
    const d = dev.current, r = rng.current, g = gen.current, f = focusRef.current, b = bandsRef.current;
    if (!d || !r) return;
    const jobs: (Fine | null)[] = f === "all" ? [null, ...b] : [f];
    const pass: Pass = { full: null, fines: [], bands: b };
    for (const [i, job] of jobs.entries()) {
      if (jobs.length > 1) setProgress({ band: job?.band ?? null, at: i + 1, of: jobs.length });
      // The device's point count, so it keeps its settings.
      const scan = await d.scan(job ? { start: job.start, stop: job.stop, points: r.points } : r);
      // Disconnected, a recall, or the fine bands or focus changed, while it swept.
      if (gen.current !== g) break;
      if (scan.hz.length < 2) throw new VnaError("The sweep came back empty.");
      if (job) pass.fines.push({ fine: job, scan }); else pass.full = scan;
    }
    if (!hold) await d.resume();
    if (gen.current !== g || dev.current !== d) return;
    const at = slotNow.current;
    sink.current(pass, d.info, r, at === null ? null : slotLabel(slotList.current?.[at]));
  }, []);

  const connect = useCallback(async (): Promise<void> => {
    if (typeof serial === "string") { setNote(serial); return; }
    try {
      const link = await connectPort(serial);
      if (!link) return;
      setConnecting(true);
      const d = await NanoVNA.open(link, log);
      log(d.info);
      const r = await d.range(), terms = await d.cal();
      const list = loadSlots(d.info);
      setSlots(list);
      setSlot(slotOf(list, { range: r, cal: terms }));
      setCal(terms);
      dev.current = d;
      rng.current = r;
      // Unplugged or turned off: the panel says so at once, with no command running.
      void link.gone?.then(() => {
        if (dev.current !== d) return;
        usage.vnaUnplugged();
        setNote(GONE);
        void disconnect();
      });
      dropFine();
      setDevice(d);
      setRange(r);
      setNote("");
      usage.vnaConnected();
      await sweepOnce();
    } catch (e) {
      // A failure before the NanoVNA connected. One after it is the device's.
      if (!dev.current) usage.vnaFailed();
      fail(e);
    } finally {
      setConnecting(false);
    }
  }, [serial, sweepOnce, fail]);

  /** Set when a sweep is asked for while one is running: it runs once more after. */
  const again = useRef(false);
  const sweep = useCallback(async (): Promise<void> => {
    if (liveOn.current) return;
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    setWaiting("Sweeping");
    try {
      do { again.current = false; await sweepOnce(); } while (again.current && !liveOn.current && dev.current);
    } catch (e) { fail(e); } finally { busy.current = false; setProgress(null); setWaiting(null); }
  }, [sweepOnce, fail]);

  /** Set the fine bands and the focus, then sweep; Live scans them on its next pass. */
  const refocus = useCallback(async (b: readonly Fine[], f: Focus): Promise<void> => {
    if (!dev.current) return;
    keepFine(b, f);
    if (!liveOn.current) await sweep();
  }, [sweep]);

  /** The fine bands with `add` in, each band once, low to high. */
  const withBands = (add: readonly Fine[]): Fine[] =>
    [...bandsRef.current.filter((x) => !add.some((a) => a.band === x.band)), ...add].sort((a, b) => a.start - b.start);

  const setFine = useCallback((f: Fine | null): Promise<void> => (f ? refocus(withBands([f]), f) : refocus([], null)), [refocus]);
  const fineAll = useCallback((list: readonly Fine[]): Promise<void> =>
    (list.length ? refocus(withBands(list), "all") : Promise.resolve()), [refocus]);
  const setAll = useCallback((): Promise<void> =>
    (bandsRef.current.length ? refocus(bandsRef.current, "all") : Promise.resolve()), [refocus]);

  const setLive = useCallback((on: boolean): void => {
    if (!on) { stopLive(); return; }
    if (liveOn.current) return;
    liveOn.current = true;
    setLiveState(true);
    usage.liveStarted();
    void (async () => {
      try {
        while (liveOn.current && dev.current) {
          await sweepOnce(true);
          // Let the page draw and take clicks between sweeps, even when a reply arrives at once.
          await new Promise((r) => setTimeout(r, 0));
        }
        await dev.current?.resume();
      } catch (e) {
        fail(e);
      }
      setProgress(null);
      stopLive();
    })();
  }, [sweepOnce, fail]);

  const recall = useCallback(async (slot: number): Promise<void> => {
    const d = dev.current;
    if (!d) return;
    setWaiting(`Loading slot ${slot}`);
    try {
      dropFine();
      const r = await d.recall(slot);
      if (!r) { setNote(`Slot ${slot} is empty. The NanoVNA kept its calibration.`); return; }
      setNote("");
      usage.slotRecalled();
      setSlot(slot);
      setCal(await d.cal());
      rng.current = r;
      setRange(r);
      if (!liveOn.current) await sweepOnce();
    } catch (e) {
      fail(e);
    } finally {
      setWaiting(null);
    }
  }, [sweepOnce, fail]);

  /** Read the device's range and slot again, and sweep when the range changed. */
  const follow = useCallback(async (d: NanoVNA): Promise<void> => {
    const was = rng.current, r = await d.range(), terms = await d.cal();
    const at = slotOf(slotList.current, { range: r, cal: terms });
    if (dev.current !== d) return;
    setSlot(at);
    setCal(terms);
    if (was && r.start === was.start && r.stop === was.stop && r.points === was.points) return;
    dropFine();
    rng.current = r;
    setRange(r);
    if (!liveOn.current) await sweepOnce();
  }, [sweepOnce]);

  const reread = useCallback(async (): Promise<void> => {
    const d = dev.current;
    if (!d) return;
    try { await follow(d); } catch (e) { fail(e); }
  }, [follow, fail]);

  const readSlots = useCallback(async (): Promise<void> => {
    const d = dev.current;
    if (!d || busy.current) return;
    stopLive();
    busy.current = true;
    setReading(true);
    try {
      const got = await readAll(d, d.info.slots, (i) => setWaiting(`Reading the slots · ${i + 1} of ${d.info.slots}`));
      if (dev.current !== d) return;
      usage.slotsRead();
      storeSlots(d.info, got.slots);
      setSlots(got.slots);
      setNote(got.restored ? "" : `The calibration you had before Read wasn't in any slot. The NanoVNA is now using slot ${got.at}.`);
      await follow(d);
    } catch (e) {
      fail(e);
    } finally {
      busy.current = false;
      setReading(false);
      setWaiting(null);
    }
  }, [follow, fail]);

  /** After `save` or `clearconfig` in the shell, the slots it changed. */
  const saved = async (d: NanoVNA, line: string, out: string[]): Promise<void> => {
    if (out.some((l) => /usage/i.test(l))) return;
    if (/^clearconfig\b/.test(line)) {
      // A wrong key answers "Key unmatched." and erases nothing.
      if (!out.some((l) => /cleared/i.test(l))) return;
      storeSlots(d.info, null); setSlots(null); setSlot(null); return;
    }
    const n = /^save\s+(\d+)$/.exec(line)?.[1];
    const list = slotList.current;
    if (n === undefined || !list || +n >= list.length) return;
    const next = list.slice(), terms = await d.cal();
    next[+n] = { kind: "set", range: await d.range(), cal: terms };
    storeSlots(d.info, next);
    setSlots(next);
    setSlot(+n);
    setCal(terms);
  };

  const command = useCallback(async (line: string): Promise<string[]> => {
    const d = dev.current;
    if (!d) throw new VnaError("The NanoVNA is not connected.", true);
    try {
      const out = await d.command(line, commandMs(line));
      await saved(d, line.trim().split(/\s+/).join(" "), out);
      return out;
    } catch (e) {
      if (!(e instanceof VnaError) || e.closed) void disconnect();
      throw e;
    }
  }, [disconnect]);

  // Let go of the port when the page goes.
  useEffect(() => () => {
    liveOn.current = false;
    const d = dev.current;
    void d?.resume().catch(() => undefined).finally(() => d.close());
  }, []);

  return {
    unsupported: typeof serial === "string" ? serial : "",
    device, range, live, note, connect, disconnect, sweep, setLive, recall, slots, slot, reading, readSlots, command, reread, bands, focus, setFine, fineAll, setAll, progress, connecting, waiting, cal,
  };
}
