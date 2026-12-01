/**
 * ParametricEqPanel: parametric EQ + AutoEQ import.
 *
 * Layout:
 *   ┌─ mode bar (Graphic ↔ Parametric) ────────────────────────────┐
 *   │  [only shown when EQ section is open in StudioDeck]           │
 *   ├─ preamp row ──────────────────────────────────────────────────┤
 *   ├─ band list (add / remove / type / freq / gain / Q / toggle) ──┤
 *   ├─ freq-response SVG preview ───────────────────────────────────┤
 *   └─ AutoEQ import (file + paste) ────────────────────────────────┘
 */

import { useRef, useState, useCallback, useMemo, useEffect } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { usePlayerStore } from "../store/usePlayerStore";
import type { ParamBand, EqMode } from "../store/usePlayerStore";
import { nativeEngine } from "../audio/nativeEngine";
import styles from "./ParametricEqPanel.module.css";

// ── Built-in parametric presets ───────────────────────────────────────────────

interface ParamPreset {
  name: string;
  preamp: number;
  bands: ParamBand[];
}

const PARAM_PRESETS: ParamPreset[] = [
  {
    name: "Flat",
    preamp: 0,
    bands: [],
  },
  {
    name: "Gentle Bass Boost",
    preamp: -3,
    bands: [
      { filterType: "lowShelf", freq: 80, gainDb: 4, q: 0.707, enabled: true },
      { filterType: "peaking", freq: 200, gainDb: 2, q: 1.5, enabled: true },
    ],
  },
  {
    name: "Treble Air",
    preamp: -2,
    bands: [
      { filterType: "highShelf", freq: 8000, gainDb: 3, q: 0.707, enabled: true },
      { filterType: "peaking", freq: 12000, gainDb: 2, q: 1.0, enabled: true },
    ],
  },
  {
    name: "Sub Rolloff",
    preamp: 0,
    bands: [{ filterType: "highPass", freq: 20, gainDb: 0, q: 0.707, enabled: true }],
  },
  {
    name: "Presence Boost",
    preamp: -3,
    bands: [
      { filterType: "peaking", freq: 3000, gainDb: 3, q: 2.0, enabled: true },
      { filterType: "peaking", freq: 6000, gainDb: 2, q: 2.0, enabled: true },
    ],
  },
];

const DEFAULT_BAND: ParamBand = {
  filterType: "peaking",
  freq: 1000,
  gainDb: 0,
  q: 1.0,
  enabled: true,
};

const FILTER_TYPE_LABELS: Record<ParamBand["filterType"], string> = {
  peaking: "Peak",
  lowShelf: "Lo Shelf",
  highShelf: "Hi Shelf",
  lowPass: "Lo Pass",
  highPass: "Hi Pass",
  notch: "Notch",
};

const FILTER_TYPES: ParamBand["filterType"][] = [
  "peaking",
  "lowShelf",
  "highShelf",
  "lowPass",
  "highPass",
  "notch",
];

// Gain-less filter types: the gain field is irrelevant for these.
const GAINLESS: Set<ParamBand["filterType"]> = new Set(["lowPass", "highPass", "notch"]);

// ── Frequency-response SVG preview ───────────────────────────────────────────

const W = 400;
const H = 80;
const F_MIN = 20;
const F_MAX = 20000;
const DB_RANGE = 20; // ±20 dB display range

/** Convert frequency (Hz) to SVG x coordinate. */
function freqToX(f: number): number {
  return ((Math.log10(f) - Math.log10(F_MIN)) / (Math.log10(F_MAX) - Math.log10(F_MIN))) * W;
}

/** Convert dB to SVG y coordinate (0 dB = midline). */
function dbToY(db: number): number {
  return H / 2 - (db / DB_RANGE) * (H / 2);
}

/**
 * Map a precomputed response curve (dB per log-spaced point, from `engine_eq_curve`)
 * to an SVG path. The grid mirrors the Rust command: `curve.length` points log-spaced
 * across F_MIN..F_MAX, so index → frequency → x lines up exactly. The dB values arrive
 * pre-summed and clamped to ±DB_RANGE, so this is pure geometry: no DSP math here.
 */
function buildResponsePath(curve: number[]): string {
  if (curve.length < 2) return "";
  const last = curve.length - 1;
  const points = curve.map((db, i): [number, number] => {
    const f = F_MIN * Math.pow(F_MAX / F_MIN, i / last);
    return [freqToX(f), dbToY(db)];
  });
  return (
    `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}` +
    points
      .slice(1)
      .map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`)
      .join("")
  );
}

// ── AutoEQ paste dialog ───────────────────────────────────────────────────────

function AutoEqPasteDialog({
  onImport,
  onClose,
}: {
  onImport: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <div className={styles.pasteOverlay} onClick={onClose}>
      <div className={styles.pasteDialog} onClick={(e) => e.stopPropagation()}>
        <div className={styles.pasteHead}>
          <span className={styles.pasteTitle}>Paste AutoEQ Text</span>
          <button className={styles.pasteClose} onClick={onClose}>
            ×
          </button>
        </div>
        <textarea
          className={styles.pasteArea}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`Preamp: -6.0 dB\nFilter 1: ON PK Fc 105 Hz Gain -2.0 dB Q 0.70\n…`}
          rows={10}
          spellCheck={false}
        />
        <div className={styles.pasteActions}>
          <button className={styles.pasteCancelBtn} onClick={onClose}>
            Cancel
          </button>
          <button
            className={styles.pasteImportBtn}
            onClick={() => {
              if (text.trim()) onImport(text);
            }}
            disabled={!text.trim()}
          >
            Import
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Number input with drag support ───────────────────────────────────────────

function DragNumber({
  value,
  onChange,
  min,
  max,
  step,
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  label?: string;
}) {
  const startRef = useRef<{ y: number; v: number } | null>(null);
  return (
    <input
      type="number"
      className={styles.numInput}
      value={value.toFixed(step < 1 ? 2 : 0)}
      min={min}
      max={max}
      step={step}
      aria-label={label}
      onChange={(e) => {
        const v = parseFloat(e.target.value);
        if (!isNaN(v)) onChange(Math.max(min, Math.min(max, v)));
      }}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLInputElement).setPointerCapture(e.pointerId);
        startRef.current = { y: e.clientY, v: value };
      }}
      onPointerMove={(e) => {
        if (!startRef.current || !(e.buttons & 1)) return;
        const delta = (startRef.current.y - e.clientY) * step * 0.5;
        onChange(Math.max(min, Math.min(max, startRef.current.v + delta)));
      }}
      onPointerUp={() => {
        startRef.current = null;
      }}
    />
  );
}

// ── Main panel ────────────────────────────────────────────────────────────────

export function ParametricEqPanel() {
  const eqMode = usePlayerStore((s) => s.eqMode);
  const paramEqEnabled = usePlayerStore((s) => s.paramEqEnabled);
  const paramEqPreamp = usePlayerStore((s) => s.paramEqPreamp);
  const paramEqBands = usePlayerStore((s) => s.paramEqBands);

  const setEqMode = usePlayerStore((s) => s.setEqMode);
  const setParamEqEnabled = usePlayerStore((s) => s.setParamEqEnabled);
  const setParamEqPreamp = usePlayerStore((s) => s.setParamEqPreamp);
  const setParamEqBands = usePlayerStore((s) => s.setParamEqBands);

  const [showPaste, setShowPaste] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [presetOpen, setPresetOpen] = useState(false);

  // Frequency-response curve, computed in Rust from the same biquad coefficients that
  // produce the audio, so the preview can't drift from what's audible. Fetched on a
  // trailing requestAnimationFrame (one per change burst); the previous curve is kept
  // until the new one resolves, so dragging a band stays flicker-free.
  const [curve, setCurve] = useState<number[]>([]);
  useEffect(() => {
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      nativeEngine
        .eqCurve(paramEqBands, paramEqPreamp)
        .then((c) => {
          // Guard against a malformed/empty engine response: keep the previous
          // curve rather than crashing the preview path on a non-array.
          if (!cancelled && Array.isArray(c)) setCurve(c);
        })
        .catch(() => {
          /* keep the previous curve on failure */
        });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [paramEqBands, paramEqPreamp]);

  const responsePath = useMemo(() => buildResponsePath(curve), [curve]);

  const updateBand = useCallback(
    (index: number, patch: Partial<ParamBand>) => {
      const next = paramEqBands.map((b, i) => (i === index ? { ...b, ...patch } : b));
      setParamEqBands(next);
    },
    [paramEqBands, setParamEqBands],
  );

  const addBand = useCallback(() => {
    setParamEqBands([...paramEqBands, { ...DEFAULT_BAND }]);
  }, [paramEqBands, setParamEqBands]);

  const removeBand = useCallback(
    (index: number) => {
      setParamEqBands(paramEqBands.filter((_, i) => i !== index));
    },
    [paramEqBands, setParamEqBands],
  );

  const applyParamPreset = useCallback(
    (p: ParamPreset) => {
      setParamEqPreamp(p.preamp);
      setParamEqBands(p.bands.map((b) => ({ ...b })));
      setPresetOpen(false);
    },
    [setParamEqPreamp, setParamEqBands],
  );

  const handleAutoEqText = useCallback(
    async (text: string) => {
      setImportError(null);
      try {
        const result = await nativeEngine.parseAutoEq(text);
        setParamEqPreamp(result.preamp);
        setParamEqBands(result.bands);
        setShowPaste(false);
      } catch (e) {
        setImportError(typeof e === "string" ? e : "Parse failed: check the format.");
      }
    },
    [setParamEqPreamp, setParamEqBands],
  );

  const handleFileImport = useCallback(async () => {
    setImportError(null);
    try {
      const selected = await openDialog({
        title: "Import AutoEQ Profile",
        filters: [{ name: "AutoEQ Text", extensions: ["txt"] }],
        multiple: false,
      });
      if (!selected || typeof selected !== "string") return;
      // Read + parse in one Rust call so we don't need tauri-plugin-fs here.
      const result = await nativeEngine.importAutoEqFile(selected);
      setParamEqPreamp(result.preamp);
      setParamEqBands(result.bands);
    } catch (e) {
      setImportError(typeof e === "string" ? e : "File read or parse failed.");
    }
  }, [setParamEqPreamp, setParamEqBands]);

  // ── Mode switch bar ─────────────────────────────────────────────────────────
  const modeBar = (
    <div className={styles.modeBar}>
      <div className={styles.modeSeg}>
        {(["graphic", "parametric"] as EqMode[]).map((m) => (
          <button
            key={m}
            className={`${styles.modeBtn}${eqMode === m ? ` ${styles.modeBtnOn}` : ""}`}
            onClick={() => {
              setEqMode(m);
            }}
            title={m === "graphic" ? "10-band graphic EQ" : "N-band parametric EQ"}
          >
            {m === "graphic" ? "Graphic" : "Parametric"}
          </button>
        ))}
      </div>
    </div>
  );

  // ── When graphic mode is active, only render the mode bar ──────────────────
  if (eqMode === "graphic") {
    return <div className={styles.panel}>{modeBar}</div>;
  }

  // ── Parametric panel ────────────────────────────────────────────────────────
  return (
    <div className={styles.panel}>
      {modeBar}

      {/* Preamp + enable row */}
      <div className={styles.topRow}>
        <div className={styles.enableWrap}>
          <span className={styles.fieldLabel}>Enable</span>
          <div
            className={`${styles.slide}${paramEqEnabled ? ` ${styles.slideOn}` : ""}`}
            onClick={() => setParamEqEnabled(!paramEqEnabled)}
            title="Enable parametric EQ"
          >
            <div className={styles.slideFill} />
            <div className={styles.slideNub} />
          </div>
        </div>

        <div className={styles.preampWrap}>
          <span className={styles.fieldLabel}>Preamp</span>
          <DragNumber
            value={paramEqPreamp}
            onChange={setParamEqPreamp}
            min={-20}
            max={20}
            step={0.1}
            label="Preamp dB"
          />
          <span className={styles.unit}>dB</span>
        </div>

        {/* Preset picker */}
        <div className={styles.presetWrap}>
          <button
            className={styles.presetBtn}
            onClick={() => setPresetOpen((o) => !o)}
            aria-haspopup="listbox"
            aria-expanded={presetOpen}
          >
            Presets
            <span className={styles.presetCaret}>▾</span>
          </button>
          {presetOpen && (
            <>
              <div className={styles.presetBackdrop} onClick={() => setPresetOpen(false)} />
              <div className={styles.presetMenu} role="listbox">
                {PARAM_PRESETS.map((p) => (
                  <button
                    key={p.name}
                    role="option"
                    className={styles.presetMi}
                    onClick={() => applyParamPreset(p)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* AutoEQ import */}
        <div className={styles.importWrap}>
          <button
            className={styles.importBtn}
            onClick={handleFileImport}
            title="Import AutoEQ ParametricEQ.txt file"
          >
            Import File
          </button>
          <button
            className={styles.importBtn}
            onClick={() => setShowPaste(true)}
            title="Paste AutoEQ text"
          >
            Paste
          </button>
        </div>
      </div>

      {importError && <div className={styles.importError}>{importError}</div>}

      {/* Frequency-response curve */}
      {paramEqBands.length > 0 && (
        <div className={styles.curveWrap}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className={styles.curveSvg}
            preserveAspectRatio="none"
            aria-label="Frequency response curve"
          >
            {/* Grid: 0 dB line */}
            <line
              x1={0}
              y1={H / 2}
              x2={W}
              y2={H / 2}
              stroke="currentColor"
              strokeOpacity={0.15}
              strokeWidth={1}
            />
            {/* Response curve */}
            {responsePath && (
              <path d={responsePath} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
            )}
            {/* Band position markers */}
            {paramEqBands.map(
              (b, i) =>
                b.enabled && (
                  <line
                    key={i}
                    x1={freqToX(b.freq)}
                    y1={0}
                    x2={freqToX(b.freq)}
                    y2={H}
                    stroke="var(--accent)"
                    strokeOpacity={0.18}
                    strokeWidth={1}
                    strokeDasharray="2 3"
                  />
                ),
            )}
          </svg>
          {/* Axis labels */}
          <div className={styles.curveAxis}>
            {["20", "100", "1k", "10k", "20k"].map((l) => (
              <span key={l}>{l}</span>
            ))}
          </div>
        </div>
      )}

      {/* Band table */}
      <div className={styles.bandList}>
        {paramEqBands.length === 0 && (
          <div className={styles.emptyBands}>
            No bands. Add a filter or import an AutoEQ profile.
          </div>
        )}
        {paramEqBands.map((band, i) => (
          <div
            key={i}
            className={`${styles.bandRow}${!band.enabled ? ` ${styles.bandRowOff}` : ""}`}
          >
            {/* Enabled toggle */}
            <button
              className={`${styles.bandToggle}${band.enabled ? ` ${styles.bandToggleOn}` : ""}`}
              onClick={() => updateBand(i, { enabled: !band.enabled })}
              title={band.enabled ? "Disable band" : "Enable band"}
            >
              {band.enabled ? "●" : "○"}
            </button>

            {/* Filter type selector */}
            <select
              className={styles.typeSelect}
              value={band.filterType}
              onChange={(e) =>
                updateBand(i, { filterType: e.target.value as ParamBand["filterType"] })
              }
            >
              {FILTER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {FILTER_TYPE_LABELS[t]}
                </option>
              ))}
            </select>

            {/* Frequency */}
            <div className={styles.fieldGroup}>
              <span className={styles.fieldLabel}>Fc</span>
              <DragNumber
                value={band.freq}
                onChange={(v) => updateBand(i, { freq: Math.round(v) })}
                min={20}
                max={20000}
                step={10}
                label={`Band ${i + 1} frequency`}
              />
              <span className={styles.unit}>Hz</span>
            </div>

            {/* Gain (hidden for LP/HP/notch) */}
            {!GAINLESS.has(band.filterType) && (
              <div className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Gain</span>
                <DragNumber
                  value={band.gainDb}
                  onChange={(v) => updateBand(i, { gainDb: v })}
                  min={-20}
                  max={20}
                  step={0.1}
                  label={`Band ${i + 1} gain`}
                />
                <span className={styles.unit}>dB</span>
              </div>
            )}
            {GAINLESS.has(band.filterType) && <div className={styles.fieldGroupSpacer} />}

            {/* Q */}
            <div className={styles.fieldGroup}>
              <span className={styles.fieldLabel}>Q</span>
              <DragNumber
                value={band.q}
                onChange={(v) => updateBand(i, { q: v })}
                min={0.1}
                max={10}
                step={0.01}
                label={`Band ${i + 1} Q`}
              />
            </div>

            {/* Remove */}
            <button className={styles.removeBand} onClick={() => removeBand(i)} title="Remove band">
              ×
            </button>
          </div>
        ))}

        {/* Add band */}
        {paramEqBands.length < 20 && (
          <button className={styles.addBand} onClick={addBand}>
            + Add Filter
          </button>
        )}
      </div>

      {/* AutoEQ paste dialog */}
      {showPaste && (
        <AutoEqPasteDialog
          onImport={handleAutoEqText}
          onClose={() => {
            setShowPaste(false);
            setImportError(null);
          }}
        />
      )}
    </div>
  );
}
