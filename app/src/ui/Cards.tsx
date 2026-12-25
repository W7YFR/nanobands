/* The sidebar: one card per step. Load, Calibrate and Trace, Analyze, Export.
 * They show settings and send changes up; the state lives in App.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MODES, type LicenseClass, type OperatingMode } from "@/bands";
import { fmtF } from "@/format";
import { calibrated, slotLabel } from "@/slots";
import type { Range } from "@/vna";
import type { Fine } from "@/fine";
import { MAX_KEPT, keptNumber, type Doc, type FineSpan, type FreqCheck, type Fields, type GridNote, type Kept, type OcrNote, type Origin, type Prefs } from "./model";
import { Confirm } from "./Confirm";
import { Help } from "./Help";
import { ShellWindow, type ShellEntry } from "./ShellWindow";
import { usage } from "@/usage";
import type { Vna } from "./useVna";

export type Mode = "idle" | "pen" | "ref";

const mhz = (hz: number): number => +(hz / 1e6).toFixed(6);
const rangeText = (r: Range): string => `${mhz(r.start)}–${mhz(r.stop)} MHz · ${r.points} points`;

/** The Shell window's state. It lives in the Load card, which stays while the
 *  page shows, so the window keeps its lines and stays open when the device
 *  panel goes, as when the NanoVNA disconnects. */
function useShell(vna: Vna): { show(): void; window: React.ReactNode } {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ShellEntry[]>([]);
  const history = useRef<string[]>([]);
  const show = (): void => { vna.setLive(false); usage.shellOpened(); setOpen(true); };
  const close = useCallback((): void => { setOpen(false); void vna.reread(); }, [vna]);
  return { show, window: open && <ShellWindow vna={vna} entries={entries} onEntries={setEntries} history={history.current} onClose={close} /> };
}

/** Two ways in: the NanoVNA and a file. Either one marks the step done: a
 *  connected NanoVNA keeps its panel in view, and an open file shrinks the
 *  card to its name. Change brings back the other way in, and Disconnect. */
/** A band the Fine row offers: its fine sweep, or why it has none, and whether it has one already. */
export interface FineChoice { band: string; fine: Fine | null; why: string | null; swept: boolean }

/** + Band: every band in the NanoVNA's range. One a fine sweep would not help is grayed, with the reason.
 *  All bands, at the top, sweeps each band that is not grayed. */
function FineMenu({ choices, onPick, onAll }: {
  choices: readonly FineChoice[]; onPick(c: FineChoice): void; onAll?: (() => void) | undefined;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent): void => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent): void => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <span className="fine-menu" ref={box}>
      <button id="fineAdd" type="button" className="add" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>+ Band</button>
      {open && (
        <div id="fineMenu" role="menu" aria-label="Fine sweep a band">
          <div className="hd">Fine sweep a band</div>
          {onAll && (() => {
            const n = choices.filter((c) => c.fine).length;
            return (
              <button id="fineAll" type="button" role="menuitem" disabled={n < 2}
                onClick={() => { setOpen(false); onAll(); }}>
                <span>All bands</span><small>{n < 2 ? "fewer than 2 bands" : `${n} bands`}</small>
              </button>
            );
          })()}
          {choices.map((c) => (
            <button key={c.band} type="button" role="menuitem" disabled={!c.fine}
              onClick={() => { setOpen(false); onPick(c); }}>
              <span>{c.band}</span><small>{c.why ?? (c.swept ? "swept · sweep again" : "")}</small>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** The Keep row's sweeps, and what it does with them. */
export interface Keeper {
  kept: readonly Kept[];
  /** The index of the kept sweep the sweep on the chart is, oldest first, or -1. Its pill wears an L. */
  same: number;
  /** False while the sweep on the chart is kept already. */
  canKeep: boolean;
  /** Keep the sweep on the chart. Without it, as for an opened file, there is no + Keep. */
  onKeep?: (() => void) | undefined;
  /** Drop a kept sweep, by its index, oldest first. */
  onDrop(i: number): void;
  onClear(): void;
}

/** When a sweep was taken: the time today, or the date and time before. */
function sweptAt(ms: number): string {
  const d = new Date(ms), time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? `Today, ${time}` : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

export function LoadCard({ source, fileName, over, onBrowse, vna, fine = [], onClearFine, choices = [], suggest = null, onFine, onFineAll, keeper, origin = null, onAddKept }: {
  source: Doc["source"];
  fileName: string | null;
  over: boolean;
  onBrowse(): void;
  vna: Vna;
  /** The bands fine sweeps filled in. */
  fine?: readonly FineSpan[];
  /** ×: drop the fine sweeps and sweep the whole range. */
  onClearFine?(): void;
  /** The bands in the NanoVNA's range, for + Band. */
  choices?: readonly FineChoice[];
  /** The band the chart shows, when it can have a fine sweep and has none yet. */
  suggest?: FineChoice | null;
  /** Fine-sweep a band. Without it, as for a file, there is no Fine row. */
  onFine?: ((c: FineChoice) => void) | undefined;
  /** Fine-sweep every band that can have one. */
  onFineAll?: (() => void) | undefined;
  /** The Keep row, for a NanoVNA sweep. */
  keeper?: Keeper | undefined;
  /** Where the NanoVNA sweep came from, for the panel without the NanoVNA. */
  origin?: Origin | null;
  /** Open a Touchstone file as a kept sweep. With it, Open another file has a ▾ that offers it. */
  onAddKept?: (() => void) | undefined;
}): React.ReactElement {
  const d = vna.device;
  // A NanoVNA sweep with the NanoVNA gone, as after a reload or an unplug:
  // the panel stays, says where the sweep came from, and offers Reconnect.
  const off = !d && source === "vna";
  const why = vna.unsupported || vna.note;
  // A sweep from the NanoVNA has a file name for its export, but no file was opened.
  const opened = source === "vna" ? null : fileName;
  const [changing, setChanging] = useState(false);
  // Read asks first when the device may hold a calibration no slot keeps.
  const [asking, setAsking] = useState(false);
  // A newly opened file, or a new connection, closes the choices again.
  useEffect(() => { setChanging(false); setAsking(false); }, [opened, d]);
  const read = (): void => { setAsking(false); void vna.readSlots(); };
  const cancelAsk = useCallback((): void => setAsking(false), []);
  const shell = useShell(vna);
  const p = vna.progress, focus = vna.focus;
  const on = (band: string | null): string => band ?? "Full";
  // A pass of more than one scan says where it is: the one loading indicator.
  const status = p ? (vna.live ? `Sweeping all live · ${on(p.band)}` : `Sweeping ${on(p.band)} · ${p.at} of ${p.of}`)
    : vna.live ? (focus === "all" ? "Sweeping all live" : focus ? `Sweeping ${focus.band} live` : "Sweeping live") : vna.connecting ? "Connecting…" : "Connected";

  // The Keep row: a pill per kept sweep, newest first, to drop it, and + Keep for the NanoVNA.
  const keepRow = keeper && (
    <div className="row keep">
      <label>Keep</label>
      {/* Newest first, as the chart's pills are; + Keep under them. */}
      <span id="vnaKeep" role="group" aria-label="Kept sweeps">
        {keeper.kept.map((_, i) => ({ i, n: keptNumber(keeper.kept, i) })).reverse().map(({ i, n }) => (
          <button key={n} type="button" className={`kp k${n}`} aria-label={`Drop kept sweep ${n}`} title={`Drop kept sweep ${n}`} onClick={() => keeper.onDrop(i)}>
            {i === keeper.same && <span className="n latest">L</span>}<span className="n">{n}</span><span className="x" aria-hidden="true">×</span>
          </button>
        ))}
        {keeper.onKeep && <button id="keepBtn" type="button" className="add" disabled={!keeper.canKeep} onClick={keeper.onKeep}
          title={!keeper.canKeep ? "This sweep is kept. Sweep again to keep the next one"
            : keeper.kept.length >= MAX_KEPT ? `Keeps this sweep, and drops kept sweep ${MAX_KEPT}` : undefined}>+ Keep</button>}
      </span>
      <button id="keptClear" className="quiet" title="Drops every kept sweep" aria-label="Drop every kept sweep"
        style={keeper.kept.length ? undefined : { visibility: "hidden" }} onClick={keeper.onClear}>×</button>
      <Help text="Keeps this sweep on the chart, so you can compare new sweeps with it. You can keep up to three." />
    </div>
  );
  const board = d ? d.info : origin;
  const range = d ? vna.range : origin && { start: origin.start, stop: origin.stop, points: origin.points };
  const device = d || off ? (
    <div className={"panel" + (vna.live || p ? " live" : "") + (off ? " off" : "")} id="vnaPanel">
      <div className="panel-head">
        <span className="status"><i />{off ? (vna.connecting ? "Connecting…" : "Not connected") : status}</span>
        {/* Quiet on purpose: the shell is for those who know the NanoVNA's commands. */}
        {/* Under Change it hides but keeps its room, so the row keeps its height. */}
        <span className="panel-tools" style={changing ? { visibility: "hidden" } : undefined}>
          <button id="readSlots" className="quiet" disabled={off || vna.reading || vna.live || asking}
            title="Reads the range and calibration in each slot on the NanoVNA"
            onClick={() => (vna.slot === null ? setAsking(true) : read())}>{vna.reading ? "Reading…" : "Read"}</button>
          <button id="shellBtn" className="quiet" disabled={off} onClick={shell.show}>Shell</button>
        </span>
      </div>
      <p className="panel-sub" id="vnaInfo">{board ? <><b>{board.board}</b> · firmware {board.version}</> : <b>NanoVNA</b>}</p>
      {off && why && <p className="hint" id="vnaGone">{why}</p>}
      {/* Change shows only the ways out, so the settings step aside under it. */}
      {!changing && <>
      {off && origin && (
        <div className="row">
          <label>Swept</label>
          <span id="vnaSwept">{sweptAt(origin.at)}</span>
        </div>
      )}
      <div className="row">
        <label htmlFor="vnaSlot">Calibration</label>
        {d ? (
          <select id="vnaSlot" value={vna.slot ?? ""} disabled={vna.reading} title="Loads a saved calibration on the NanoVNA, as its RECALL menu does"
            onChange={(e) => { if (e.target.value !== "") void vna.recall(+e.target.value); }}>
            {vna.slot === null && <option value="">As set</option>}
            {Array.from({ length: d.info.slots }, (_, i) => <option key={i} value={i}>{slotLabel(vna.slots?.[i])}</option>)}
          </select>
        ) : <select id="vnaSlot" disabled><option>{origin?.slot ?? "As set"}</option></select>}
      </div>
      {/* Raw readings give a wrong SWR either way, so the warning stays until a calibration applies. */}
      {vna.cal && !calibrated(vna.cal) && (
        <p className="disclaimer vna-warn" id="vnaUncal">
          <b>No calibration applied.</b> The NanoVNA's readings are raw, so the SWR shown is wrong. Calibrate it, or load a slot that holds a calibration.
        </p>
      )}
      {asking && (
        <Confirm title="Read the slots?" action="Read slots" onConfirm={read} onCancel={cancelAsk}>
          <p>Read loads each calibration slot on the NanoVNA in turn, then goes back to the slot it started on.</p>
          <p>The calibration the NanoVNA is using now doesn't match any slot. If you haven't saved this calibration on the NanoVNA, Read will lose it.</p>
          <p>If you have saved it, you can ignore this message.</p>
        </Confirm>
      )}
      {range && (
        <div className="row">
          <label>Range</label>
          <span id="vnaRange">{rangeText(range)}</span>
        </div>
      )}
      {off && fine.length > 0 && (
        <div className="row fine">
          <label>Fine</label>
          <span id="vnaFine" role="group" aria-label="Fine sweeps">
            {fine.map((f) => <button key={f.band} type="button" disabled>{f.band}</button>)}
            <span className="fine-menu"><button type="button" className="add" disabled>+ Band</button></span>
          </span>
          <button className="quiet" disabled aria-label="Sweep the whole range">×</button>
          <Help text="Sweeps one band using all of the NanoVNA's points. That band gets more detail than a sweep of the whole range gives." />
        </div>
      )}
      {d && vna.range && onFine && (
        <div className="row fine">
          <label>Fine</label>
          {/* All, then every band with a fine sweep. Sweep and Live repeat
              the one pressed: All sweeps the whole range and each band, a
              band only itself. A click on another makes it the one, and
              sweeps it. Then the band the chart shows, and + Band for any other. */}
          <span id="vnaFine" role="group" aria-label="Fine sweeps">
            {fine.length > 0 && (
              <button id="fineEvery" type="button" aria-pressed={focus === "all"}
                title="Sweep and Live sweep the whole range and each fine band, and show them together."
                onClick={() => void vna.setAll()}>All</button>
            )}
            {fine.map((f) => (
              <button key={f.band} type="button" aria-pressed={!!focus && focus !== "all" && focus.band === f.band}
                title={`${mhz(f.lo * 1e6)}–${mhz(f.hi * 1e6)} MHz. Sweep and Live repeat the band that is pressed.`}
                onClick={() => void vna.setFine({ band: f.band, start: Math.round(f.lo * 1e6), stop: Math.round(f.hi * 1e6) })}>{f.band}</button>
            ))}
            {suggest && (
              <button id="fineSuggest" type="button" className="add" title={`Fine-sweeps ${suggest.band}, the band the chart shows`}
                onClick={() => onFine(suggest)}>+ {suggest.band}</button>
            )}
            {/* Once every band it offers is swept, a band's chip sweeps it again, so + Band goes.
                With none swept it stays, to say why no band can be. */}
            {(fine.length === 0 || choices.some((c) => c.fine && !c.swept)) && <FineMenu choices={choices} onPick={onFine} onAll={onFineAll} />}
          </span>
          {/* Hidden, not gone, with no fine sweep: the ? keeps its column. */}
          <button id="fineClear" className="quiet" title="Drops the fine sweeps and sweeps the whole range again" aria-label="Sweep the whole range"
            style={fine.length ? undefined : { visibility: "hidden" }} onClick={() => (onClearFine ? onClearFine() : void vna.setFine(null))}>×</button>
          <Help text="Sweeps one band using all of the NanoVNA's points. That band gets more detail than a sweep of the whole range gives." />
        </div>
      )}
      {keeper && keepRow}
      {off ? (
        <div className="panel-actions one">
          <button id="reconnectBtn" className="primary" disabled={!!vna.unsupported || vna.connecting} onClick={() => void vna.connect()}>
            {vna.connecting ? "Connecting…" : "Reconnect NanoVNA"}</button>
        </div>
      ) : (
        <div className="panel-actions">
          <button id="sweepBtn" className="primary" disabled={vna.live || !!p} onClick={() => void vna.sweep()}>Sweep</button>
          <button id="liveBtn" className={vna.live ? "on" : ""} disabled={!!p && !vna.live} onClick={() => vna.setLive(!vna.live)}>{vna.live ? "Hold" : "Live"}</button>
        </div>
      )}
      </>}
    </div>
  ) : (
    <div className="row">
      <button id="vnaBtn" className="wide" disabled={!!vna.unsupported || vna.connecting} onClick={() => void vna.connect()}>{vna.connecting ? "Connecting…" : "Connect NanoVNA"}</button>
    </div>
  );
  const note = why && <p className="hint" id="vnaNote">{why}</p>;
  const disconnect = d && <div className="row"><button id="vnaBtn" className="wide" onClick={() => void vna.disconnect()}>Disconnect</button></div>;
  const drop = (
    <div className={"drop" + (over ? " over" : "")} id="drop" onClick={onBrowse}>
      Drop or paste a photo of the SWR screen<br />or a Touchstone <code>.s1p</code> file, or <u>browse…</u>
    </div>
  );
  const header = (done: boolean) => (
    <h2><b className={"step" + (done ? " done" : "")} /> Load
      {done && <><span style={{ flex: 1 }}></span>
        <button id="changeBtn" className="small" onClick={() => setChanging(!changing)}>{changing ? "Cancel" : "Change"}</button></>}
    </h2>
  );

  // With a Touchstone sweep on the chart, ▾ adds a file as a kept sweep instead of opening it in its place.
  const openAnother = (
    <div className="row">
      {onAddKept ? (
        <Split id="openAnother" className="wide" label="Open another file" moreLabel="Choose how to open the file" onMain={onBrowse} items={[
          { key: "replace", label: "Replace the sweep", onPick: onBrowse },
          { key: "keep", label: "Add as a kept sweep", onPick: onAddKept },
        ]} />
      ) : <button id="openAnother" className="wide" onClick={onBrowse}>Open another file</button>}
    </div>
  );

  // With the NanoVNA connected, or a file open, the step is done. A connected
  // NanoVNA keeps its panel in view, file or not; Change holds only the ways
  // out: Disconnect, and a file instead. With only a file open, the card
  // shrinks to its name, and Change offers another file or the NanoVNA.
  if (off) {
    return (
      <div className="card" id="loadCard">
        {header(true)}
        {device}
        {changing && <div className="change">{onAddKept ? openAnother : drop}</div>}
        {shell.window}
      </div>
    );
  }
  if (d || opened) {
    return (
      <div className="card" id="loadCard">
        {header(true)}
        {opened && <p className="loaded" id="fileName">{opened}</p>}
        {/* An opened file has no panel: its kept sweeps sit under its name. */}
        {opened && !d && keeper && keeper.kept.length > 0 && <div className="file-keep">{keepRow}</div>}
        {d && device}
        {d && note}
        {changing && (
          <div className="change">
            {d ? disconnect : openAnother}
            <div className="or">or</div>
            {d ? (opened || onAddKept ? openAnother : drop) : <>{device}{note}</>}
          </div>
        )}
        {shell.window}
      </div>
    );
  }
  return (
    <div className="card" id="loadCard">
      {header(false)}
      {device}
      {note}
      <div className="or">or</div>
      {drop}
      {shell.window}
    </div>
  );
}

/** One line of what the app found: ✓ when it worked, ! when it needs you, … while it works. */
function Stat({ ok, id, children }: { ok: boolean | null; id?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <p className={"stat" + (ok === true ? " ok" : ok === false ? " bad" : "")} id={id}>
      <span className="ic">{ok === true ? "✓" : ok === false ? "!" : "…"}</span><span>{children}</span>
    </p>
  );
}

/** A button that reads as part of a line of text. */
function TextButton({ id, onClick, children }: { id?: string; onClick(): void; children: React.ReactNode }): React.ReactElement {
  return <button type="button" className="text" id={id} onClick={onClick}>{children}</button>;
}

function GridStat({ note, straight, onStraight }: { note: GridNote; straight: boolean; onStraight(): void }): React.ReactElement {
  return note.kind === "found"
    ? <Stat ok id="gridNote">Grid found · <TextButton id="gridEdit" onClick={onStraight}>{straight ? "Edit corners" : "Straighten"}</TextButton></Stat>
    : <Stat ok={false} id="gridNote">No grid found. Drag the photo's corners onto it.</Stat>;
}

function OcrStat({ note, onUse }: { note: OcrNote; onUse(): void }): React.ReactElement {
  const f = (x: number): number => +x.toFixed(6);
  switch (note.kind) {
    case "looking": return <Stat ok={null} id="ocrNote">Reading the sweep from the photo</Stat>;
    case "read": return <Stat ok id="ocrNote">Sweep read from the photo: {f(note.start)}–{f(note.stop)} MHz{note.scale ? `, SWR ${f(note.scale.bot)}–${f(note.scale.top)}` : ""}</Stat>;
    case "offer": return <Stat ok={null} id="ocrNote">The photo says {f(note.start)}–{f(note.stop)} MHz. <TextButton id="ocrUse" onClick={onUse}>Use it</TextButton></Stat>;
    case "none": return <Stat ok={false} id="ocrNote">No sweep found on the photo. Enter it below.</Stat>;
    case "foreign": return <Stat ok={false} id="ocrNote">This doesn't look like a NanoVNA screen. Try another photo, or enter the sweep below.</Stat>;
    case "failed": return <Stat ok={false} id="ocrNote">Couldn't read the photo's text. Enter the sweep below.</Stat>;
  }
}

/** Whether the fields give a sweep the chart can use. */
const sweepSet = (f: Fields): boolean => {
  const a = parseFloat(f.start), b = parseFloat(f.stop);
  return Number.isFinite(a) && Number.isFinite(b) && b > a;
};

export function CalibrateCard({ fields, onField, grid, ocr, straight, onStraight, onUseOcr, onDetectGrid, mode, onRefMode, refs, onRemoveRef }: {
  fields: Fields;
  onField(k: keyof Fields, v: string): void;
  grid: GridNote | null;
  ocr: OcrNote | null;
  /** The photo is squared up on its corners; false while they are edited. */
  straight: boolean;
  onStraight(): void;
  onUseOcr(): void;
  onDetectGrid(): void;
  mode: Mode;
  onRefMode(): void;
  refs: readonly { u: number; f: number }[];
  onRemoveRef(j: number): void;
}): React.ReactElement {
  const num = (k: keyof Fields, id: string): React.ReactElement => (
    <input type="number" id={id} step="any" value={fields[k]} onChange={(e) => onField(k, e.target.value)} />
  );
  const done = sweepSet(fields);
  // Folded when the app finished the step itself: the grid found and the
  // sweep read. Typing never folds it, so it cannot close under the cursor.
  const auto = grid?.kind === "found" && ocr?.kind === "read";
  const [open, setOpen] = useState(!auto);
  useEffect(() => setOpen(!auto), [auto]);
  const shut = done && !open;
  return (
    <div className="card" id="calCard">
      <h2><b className={"step" + (done ? " done" : "")} /> Calibrate <span style={{ flex: 1 }}></span>
        {done && <button id="calToggle" className="small" onClick={() => setOpen(!open)}>{open ? "Done" : "Change"}</button>}
      </h2>
      {shut && <p className="loaded" id="calSummary">{fields.start}–{fields.stop} MHz · SWR {fields.bot}–{fields.top}</p>}
      <div hidden={shut}>
        {(grid || ocr) && (
          <div className="stats">
            {grid && <GridStat note={grid} straight={straight} onStraight={onStraight} />}
            {ocr && <OcrStat note={ocr} onUse={onUseOcr} />}
          </div>
        )}
        <div className="form">
          <label htmlFor="fStart">Start (MHz)</label>{num("start", "fStart")}<Help text="The frequency at the grid's left edge." />
          <label htmlFor="fStop">Stop (MHz)</label>{num("stop", "fStop")}<Help text="The frequency at the grid's right edge." />
          <label htmlFor="swrTop">Top SWR</label>{num("top", "swrTop")}<Help text="The SWR at the grid's top line." />
          <label htmlFor="swrBot">Bottom SWR</label>{num("bot", "swrBot")}<Help text="The SWR at the grid's bottom line." />
          <button id="gridBtn" className="span" onClick={onDetectGrid}>Detect grid</button>
          <Help text="Finds the grid again and squares the photo up on it." />
          <button id="refBtn" className={"span" + (mode === "ref" ? " on" : "")} onClick={onRefMode}>+ Frequency reference</button>
          <Help text="Click two points on the photo where you know the frequency. NanoBands works out the start and stop frequencies from them." />
        </div>
        {refs.length > 0 && (
          <div className="refs" id="refs">
            {refs.map((r, j) => <span key={j}>{r.f} MHz <i onClick={() => onRemoveRef(j)}>×</i></span>)}
            {refs.length === 1 && <> <span style={{ border: "none", background: "none" }}>add one more…</span></>}
          </div>
        )}
      </div>
    </div>
  );
}

export function TraceCard({ trace, mode, onAutoTrace, onPen, onErase, sens, onSens, retrace }: {
  /** How the photo's trace was made, or null with no trace. */
  trace: { auto: boolean; edited: boolean } | null;
  mode: Mode;
  onAutoTrace(): void;
  onPen(): void;
  onErase(): void;
  sens: string;
  onSens(v: string): void;
  retrace: boolean;
}): React.ReactElement {
  const done = !!trace && !retrace;
  // Folded when the auto-trace did the step, and opened when it needs you:
  // no trace, or moved corners. A pen fix leaves it as it is, so the photo
  // does not move under the pen.
  const auto = done && trace.auto && !trace.edited;
  const [open, setOpen] = useState(!auto);
  useEffect(() => { if (auto) setOpen(false); else if (!done) setOpen(true); }, [auto, done]);
  const shut = done && !open;
  const how = !trace ? "" : trace.auto ? (trace.edited ? "Traced automatically, then fixed with the pen" : "Traced automatically") : "Traced with the pen";
  return (
    <div className="card" id="traceCard">
      <h2><b className={"step" + (done ? " done" : "")} /> Trace <span style={{ flex: 1 }}></span>
        {done && <button id="traceToggle" className="small" onClick={() => setOpen(!open)}>{open ? "Done" : "Change"}</button>}
      </h2>
      {shut && <p className="loaded" id="traceSummary">{how}</p>}
      <div hidden={shut}>
        <div className="stats">
          {retrace
            ? <Stat ok={false} id="retraceHint">Corners moved. <TextButton onClick={onAutoTrace}>Auto-trace</TextButton> again to fit them.</Stat>
            : trace ? <Stat ok id="traceNote">{how}</Stat>
            : <Stat ok={false} id="traceNote">No trace yet. Auto-trace it, or draw it with the pen.</Stat>}
        </div>
        <div className="form">
          <button id="traceBtn" className={"span" + (trace ? "" : " primary")} onClick={onAutoTrace}>Auto-trace curve</button>
          <Help text="Finds the yellow curve on the photo and traces it." />
          <button id="penBtn" className={"span" + (mode === "pen" ? " on" : "")} onClick={onPen}>✎ Pen fix</button>
          <Help text="Drag along the curve on the photo to redraw that stretch." />
          <button id="clearBtn" className="span" disabled={!trace} onClick={onErase}>Erase trace</button>
          <Help text="Removes the trace, to draw it from scratch with the pen." />
          <label htmlFor="sens">Sensitivity</label>
          <input type="range" id="sens" min="20" max="140" value={sens} onChange={(e) => onSens(e.target.value)} />
          <Help text="Slide left to pick up a fainter curve. Slide right to ignore more of the background." />
        </div>
      </div>
    </div>
  );
}

/** The SWR at the checked frequency and whether you may transmit there. A
 *  missing SWR leaves the verdict to the band plan alone. */
function CheckResult({ c, sweep, thr, top, onView }: {
  c: FreqCheck;
  sweep: [number, number] | null;
  thr: number;
  top: number;
  onView(): void;
}): React.ReactElement {
  const known = !Number.isNaN(c.swr);
  // An SWR at the top of the scale may be any higher, so it never passes.
  const over = known && (c.swr > thr || c.clipped);
  const swrText = !sweep ? "No sweep loaded"
    : c.f < sweep[0] || c.f > sweep[1] ? `Outside the sweep (${fmtF(sweep[0])}–${fmtF(sweep[1])} MHz)`
    : !known ? "No reading here"
    : c.clipped ? `SWR ≥ ${top}, off the top of the scale`
    : `SWR ${c.swr.toFixed(2)}${over ? `, over Max SWR ${thr}` : ""}`;
  const planText = c.seg ? `${c.band!.name} · ${MODES[c.seg[2]].label}` : (c.band ? `${c.band.name} · ` : "") + c.why;
  const verdict = c.ok ? "ok" : c.why || over ? "no" : null;
  const inSweep = !!sweep && c.f >= sweep[0] && c.f <= sweep[1];
  return (
    <div className="stats check" id="freqCheck">
      {(verdict || inSweep) && (
        <p className="stat verdict">
          {verdict && <span className={"pill " + verdict}>{verdict === "ok" ? "You may transmit" : "Do not transmit"}</span>}
          {inSweep && <button id="freqView" className="small" onClick={onView}>View</button>}
        </p>
      )}
      <p className={"stat" + (known ? (over ? " bad" : " ok") : "")}><span className="ic">{known ? (over ? "✗" : "✓") : "–"}</span>{swrText}</p>
      <p className={"stat" + (c.seg ? " ok" : " bad")}><span className="ic">{c.seg ? "✓" : "✗"}</span>{planText}</p>
    </div>
  );
}

export const AnalyzeCard = memo(function AnalyzeCard({ prefs, onPref, onPin, onView, check, sweep, thr, top }: {
  prefs: Prefs;
  onPref<K extends keyof Prefs>(k: K, v: Prefs[K]): void;
  /** Enter in Frequency: pin it to the chart. */
  onPin(): void;
  /** View: zoom the chart to the frequency. */
  onView(): void;
  check: FreqCheck | null;
  sweep: [number, number] | null;
  thr: number;
  top: number;
}): React.ReactElement {
  const freqIn = useRef<HTMLInputElement>(null);
  return (
    <div className="card">
      <h2><b className="step" /> Analyze</h2>
      <div className="form">
        <label htmlFor="thr">Max SWR</label>
        <input type="number" id="thr" step="0.1" value={prefs.thr} onChange={(e) => onPref("thr", e.target.value)} />
        <Help text="Frequencies at or under this SWR count as usable." />
        <label htmlFor="cls">License</label>
        <select id="cls" value={prefs.cls} onChange={(e) => onPref("cls", e.target.value as LicenseClass)}>
          <option value="E">Amateur Extra</option><option value="A">Advanced</option><option value="G">General</option><option value="T">Technician</option>
        </select>
        <Help text="Shows only the segments this class may use." />
        <label htmlFor="mode">Mode</label>
        <select id="mode" value={prefs.mode} onChange={(e) => onPref("mode", e.target.value as OperatingMode)}>
          <option value="any">Any mode</option><option value="phone">Phone (SSB/AM/FM)</option><option value="cw">CW</option><option value="data">RTTY / digital</option>
        </select>
        <Help text="Shows only the segments that allow this mode." />
        <label htmlFor="prom">Dip/peak min.</label>
        <input type="number" id="prom" step="0.05" value={prefs.prom} onChange={(e) => onPref("prom", e.target.value)} />
        <Help text="Smaller dips and peaks are not marked." />
        <label htmlFor="freq">Frequency</label>
        <span className="clearable">
          <input type="number" id="freq" ref={freqIn} step="0.001" min="0" placeholder="MHz" value={prefs.freq} onChange={(e) => onPref("freq", e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") onPin(); }} />
          {prefs.freq && <button type="button" className="clear" id="freqClear" aria-label="Clear frequency"
            onClick={() => { onPref("freq", ""); freqIn.current?.focus(); }}>
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1L7 7M7 1L1 7" /></svg>
          </button>}
        </span>
        <Help text="Type a frequency in MHz to mark it on the chart and see whether you may transmit there. Press Enter, or click the mark, to pin the frequency." />
      </div>
      {check && <CheckResult c={check} sweep={sweep} thr={thr} top={top} onView={onView} />}
    </div>
  );
});

/** Files to save. A file that does not apply to what is loaded is left out;
 *  one with nothing to save yet is off. */
/** What an export saves: the sweep, one kept sweep by its number, or all of them in a .zip. */
export type ExportPick = "latest" | number | "all";

/** A kept sweep Export can save, by its number. `s1p`: it has Touchstone data. */
export interface ExportKept { n: number; s1p: boolean }

/** A row of a split button's menu: a mark in a slot of its own, so the names line up, and a note at the right. */
export interface SplitItem { key: string; label: string; mark?: React.ReactNode; note?: string; disabled?: boolean; onPick(): void }

/** A button with a ▾ at its end. The button does the usual thing; ▾ opens a
 *  menu of the others. The menu opens downward, or upward where the window
 *  has no room below. It sits on the window, not in the sidebar, which would
 *  cut it off, so a scroll or a resize closes it. */
function Split({ id, label, moreLabel, onMain, items, className }: {
  id: string; label: string; moreLabel: string; onMain(): void; items: readonly SplitItem[]; className?: string;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties | null>(null);
  const box = useRef<HTMLSpanElement>(null), menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent): void => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent): void => { if (e.key === "Escape") setOpen(false); };
    const close = (): void => setOpen(false);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close);
    };
  }, [open]);
  // Down when it fits under the button, up when it fits only above.
  useLayoutEffect(() => {
    if (!open || !box.current || !menu.current) { setPlace(null); return; }
    const r = box.current.getBoundingClientRect(), h = menu.current.offsetHeight, gap = 4, edge = 8;
    const down = r.bottom + gap + h <= window.innerHeight - edge || r.top - gap - h < edge;
    setPlace({ left: r.left, width: r.width, ...(down ? { top: r.bottom + gap } : { bottom: window.innerHeight - r.top + gap }) });
  }, [open]);
  return (
    <span className={"split" + (className ? " " + className : "")} ref={box}>
      <button id={id} type="button" className="main" onClick={onMain}>{label}</button>
      <button type="button" className="more" aria-haspopup="menu" aria-expanded={open} aria-label={moreLabel} onClick={() => setOpen(!open)}>▾</button>
      {open && (
        <div className="split-menu" role="menu" aria-label={label} ref={menu} style={place ?? { visibility: "hidden" }}>
          {items.map((it) => (
            <button key={it.key} type="button" role="menuitem" disabled={it.disabled} onClick={() => { setOpen(false); it.onPick(); }}>
              <span>{it.mark}{it.label}</span>{it.note && <small>{it.note}</small>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** An export button. With sweeps kept, its menu saves the latest sweep, one kept sweep, or all of them. */
function SplitExport({ id, label, onSave, kept, s1p = false }: {
  id: string; label: string; onSave: (pick: ExportPick) => void; kept: readonly ExportKept[]; s1p?: boolean;
}): React.ReactElement {
  if (!kept.length) return <button id={id} onClick={() => onSave("latest")}>{label}</button>;
  const items: SplitItem[] = [
    { key: "latest", label: "Latest", mark: <i className="mk latest" />, onPick: () => onSave("latest") },
    ...kept.map((k): SplitItem => ({
      key: `kept${k.n}`, label: `Kept sweep ${k.n}`, mark: <i className={`mk n k${k.n}`}>{k.n}</i>,
      ...(s1p && !k.s1p ? { disabled: true, note: "no Touchstone data" } : {}), onPick: () => onSave(k.n),
    })),
    {
      key: "all", label: "All (.zip)", onPick: () => onSave("all"),
      mark: <i className="mk all"><svg viewBox="0 0 15 15" aria-hidden="true"><rect x="4.5" y="1.5" width="9" height="9" rx="2" /><rect x="1.5" y="4.5" width="9" height="9" rx="2" /></svg></i>,
    },
  ];
  return <Split id={id} label={label} moreLabel={`Choose which ${label} to save`} onMain={() => onSave("latest")} items={items} />;
}

export function ExportCard({ onPhoto, onChart, onCsv, onS1p, kept = [] }: {
  onPhoto: (() => void) | null;
  onChart: (() => void) | null;
  onCsv: ((pick: ExportPick) => void) | null;
  onS1p: ((pick: ExportPick) => void) | null;
  /** The kept sweeps, newest first, for the SWR and Touchstone menus. */
  kept?: readonly ExportKept[];
}): React.ReactElement {
  return (
    <div className="card" id="exportCard">
      <h2>Export</h2>
      <div className="stack">
        {onPhoto && <button id="expPhoto" onClick={onPhoto}>Photo with overlay (.png)</button>}
        <button id="expChart" disabled={!onChart} onClick={onChart ?? undefined}>Chart (.png)</button>
        {onCsv ? <SplitExport id="expCsv" label="SWR (.csv)" onSave={onCsv} kept={kept} /> : <button id="expCsv" disabled>SWR (.csv)</button>}
        {onS1p && <SplitExport id="expS1p" label="Touchstone (.s1p)" onSave={onS1p} kept={kept} s1p />}
      </div>
    </div>
  );
}
