/**
 * Aether component variants: the soft-neumorphic per-slot presentations: a ticked domed
 * volume knob, two-part EQ faders, round transport buttons, a recessed seek with an accent
 * playhead, and a horizontal LED meter. Each consumes the same shared hook as its Porcelain
 * counterpart, so it drops into any slot. Material via ./aether-variants.module.css (reads the
 * Aether tokens that ./aether.css sets under [data-skin="aether"]).
 *
 * Components only: VariantDefinitions are assembled in src/skin/registerVariants.ts.
 */
import { type CSSProperties } from "react";
import { formatTime } from "../../lib/format";
import { Spectrum } from "../../player/Spectrum";
import { useEq } from "../../hooks/useEq";
import { useVolume } from "../../hooks/useVolume";
import { useScrub } from "../../hooks/useScrub";
import { useTransport } from "../../hooks/useTransport";
import s from "./aether-variants.module.css";

/* ---- ticked domed volume knob (mono ticks fill to value; current tick = accent) ---- */
const KNOB_TICKS = 25;
const KNOB_R = 38.7; // tick ring radius for the 64px dial
export function AetherVolume() {
  const vol = useVolume();
  const value = (vol.deg + 135) / 270; // 0..1
  let litMax = -1;
  for (let i = 0; i < KNOB_TICKS; i++) if (i / (KNOB_TICKS - 1) <= value + 1e-6) litMax = i;
  return (
    <div
      className={s.vol}
      title="Volume (drag or scroll)"
      role="slider"
      tabIndex={0}
      aria-label="Volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      onPointerDown={vol.onPointerDown}
      onWheel={vol.onWheel}
    >
      <div className={s.ticks} aria-hidden="true">
        {Array.from({ length: KNOB_TICKS }, (_, i) => {
          const f = i / (KNOB_TICKS - 1);
          const ang = -225 + f * 270;
          const r = (ang * Math.PI) / 180;
          const x = (Math.cos(r) * KNOB_R).toFixed(1);
          const y = (Math.sin(r) * KNOB_R).toFixed(1);
          const cls = `${s.tick}${i <= litMax ? ` ${s.tickOn}` : ""}${i === litMax ? ` ${s.tickPk}` : ""}`;
          return (
            <span
              key={i}
              className={cls}
              style={{ transform: `translate(${x}px,${y}px) rotate(${(ang + 90).toFixed(1)}deg)` }}
            />
          );
        })}
      </div>
      <div className={s.body} aria-hidden="true">
        <div className={s.ring} />
        <div className={s.cap} />
        <div className={s.dial} style={{ transform: `rotate(${vol.deg}deg)` }}>
          <span className={s.ind} />
        </div>
      </div>
    </div>
  );
}

/* ---- two-part EQ faders ---- */
export function AetherEq() {
  const eq = useEq();
  return (
    <div className={s.eqfaders}>
      {eq.bands.map((b, i) => {
        const t = eq.norm(i);
        return (
          <div
            className={s.fader}
            key={b}
            style={{ "--y": `${(t * 100).toFixed(1)}%` } as CSSProperties}
          >
            <div
              className={s.rail}
              {...eq.railHandlers(i)}
              role="slider"
              tabIndex={0}
              aria-label={`EQ ${b}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(t * 100)}
            >
              <div className={s.railUp} aria-hidden="true" />
              <div className={s.railDn} aria-hidden="true" />
              <div className={s.thumb} aria-hidden="true">
                <span className={s.grip} />
              </div>
            </div>
            <div className={s.fl} aria-hidden="true">
              {b}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---- spectrum (reuse the chassis deck-spec/well/screen wrappers, Aether-tokened) ---- */
export function AetherSpectrum() {
  return (
    <div className="deck-spec">
      <div className="well">
        <div className="screen">
          <Spectrum bands={46} segs={30} />
        </div>
      </div>
    </div>
  );
}

/* ---- round transport buttons (mono play pill) ---- */
export function AetherTransport() {
  const tr = useTransport();
  return (
    <div
      className={`${s.controls}${!tr.hasQueue ? ` ${s.dim}` : ""}`}
      role="group"
      aria-label="Playback controls"
    >
      <button
        className={`${s.rbtn} ${s.rbtnSm}${tr.shuffle ? ` ${s.on}` : ""}`}
        title="Shuffle"
        onClick={tr.toggleShuffle}
        aria-label="Shuffle"
        aria-pressed={tr.shuffle}
      >
        <svg viewBox="0 0 24 24">
          <path d="M3 7h4l9 10h5M16 7h5v5M3 17h4l3-3.4" />
        </svg>
      </button>
      <button className={s.rbtn} title="Previous" onClick={tr.prev} aria-label="Previous track">
        <svg viewBox="0 0 24 24">
          <path d="M7 6h2v12H7zM19 6v12l-9-6z" />
        </svg>
      </button>
      <button
        className={`${s.rbtn} ${s.play}`}
        title="Play / Pause"
        onClick={tr.togglePlay}
        aria-label={tr.isPlaying ? "Pause" : "Play"}
      >
        {tr.isPlaying ? (
          <svg viewBox="0 0 24 24">
            <rect x="7" y="5" width="3.4" height="14" rx="1" />
            <rect x="13.6" y="5" width="3.4" height="14" rx="1" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
        )}
      </button>
      <button className={s.rbtn} title="Next" onClick={tr.next} aria-label="Next track">
        <svg viewBox="0 0 24 24">
          <path d="M15 6h2v12h-2zM5 6l9 6-9 6z" />
        </svg>
      </button>
      <button
        className={`${s.rbtn} ${s.rbtnSm}${tr.repeat !== "off" ? ` ${s.on}` : ""}`}
        title="Repeat"
        onClick={tr.cycleRepeat}
        aria-label={`Repeat: ${tr.repeat}`}
        aria-pressed={tr.repeat !== "off"}
      >
        <svg viewBox="0 0 24 24">
          <path d="M4 9a4 4 0 0 1 4-4h9M17 5l-2-2M17 5l-2 2M20 15a4 4 0 0 1-4 4H7M7 19l2-2M7 19l2 2" />
        </svg>
      </button>
    </div>
  );
}

/* ---- recessed seek + accent playhead ---- */
export function AetherSeek() {
  const scrub = useScrub();
  const prog = scrub.progress;
  return (
    <div className={s.scrub} role="group" aria-label="Seek">
      <span className={s.time}>{formatTime(scrub.currentTime)}</span>
      <div
        className={s.strack}
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(prog * 100)}
        onPointerDown={scrub.onPointerDown}
        onPointerMove={scrub.onPointerMove}
        onPointerUp={scrub.onPointerUp}
        onPointerCancel={scrub.onPointerCancel}
      >
        <div className={s.sfill} style={{ width: `${prog * 100}%` }} />
        <div className={s.sknob} style={{ left: `${prog * 100}%` }} />
      </div>
      <span className={`${s.time} ${s.timeR}`}>-{formatTime(scrub.remaining)}</span>
    </div>
  );
}
