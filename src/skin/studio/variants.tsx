/**
 * Studio component variants: Studio's per-slot presentations, extracted verbatim from
 * StudioDeck/StudioTransport so a Studio render through the slot system is identical to today.
 * Each binds its slot's shared headless hook and reuses the existing Studio CSS-module material
 * (so the look is guaranteed unchanged). Studio keeps its own deck/transport LAYOUT; the controls
 * are slotted, but Studio renders only its OWN variants — the cross-skin Customize picker that
 * once mixed variants across skins was removed.
 *
 * Components only: the VariantDefinitions are assembled in
 * src/skin/registerVariants.ts.
 */
import { formatTime } from "../../lib/format";
import { Spectrum } from "../../player/Spectrum";
import { useEq } from "../../hooks/useEq";
import { useVolume } from "../../hooks/useVolume";
import { useScrub } from "../../hooks/useScrub";
import { useTransport } from "../../hooks/useTransport";
import deck from "./StudioDeck.module.css";
import tr from "./StudioTransport.module.css";

/* ---- arc-gauge volume knob (multi-layer: gauge SVG + convex body + flat cap + dial) ---- */
export function StudioVolume() {
  const vol = useVolume();
  const gauge = ((vol.deg + 135) / 270) * 75;
  return (
    <div
      className={tr.vol}
      title="Volume (drag or scroll)"
      role="slider"
      tabIndex={0}
      aria-label="Volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(((vol.deg + 135) / 270) * 100)}
      onPointerDown={vol.onPointerDown}
      onWheel={vol.onWheel}
    >
      <svg className={tr.volArc} viewBox="0 0 100 100" aria-hidden="true">
        <circle className={tr.volTrk} cx="50" cy="50" r="45" pathLength={100} />
        <circle
          className={tr.volVal}
          cx="50"
          cy="50"
          r="45"
          pathLength={100}
          style={{ strokeDasharray: `${gauge.toFixed(1)} ${(100 - gauge).toFixed(1)}` }}
        />
      </svg>
      <div className={tr.volBody} aria-hidden="true" />
      <div className={tr.volCap} aria-hidden="true" />
      <div className={tr.volDial} aria-hidden="true" style={{ transform: `rotate(${vol.deg}deg)` }}>
        <span className={tr.volInd} />
      </div>
    </div>
  );
}

/* ---- 10-band arc-gauge EQ knobs ---- */
export function StudioEq() {
  const eq = useEq();
  return (
    <div className={deck.eqKnobs}>
      {eq.bands.map((b, i) => {
        const t = eq.norm(i);
        return (
          <div className={deck.ctl} key={b}>
            <div
              className={deck.eqKnob}
              {...eq.knobHandlers(i)}
              role="slider"
              tabIndex={0}
              aria-label={`EQ ${b}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(t * 100)}
            >
              <svg className={deck.arc} viewBox="0 0 100 100" aria-hidden="true">
                <circle className={deck.trk} cx="50" cy="50" r="45" pathLength={100} />
                <circle
                  className={deck.val}
                  cx="50"
                  cy="50"
                  r="45"
                  pathLength={100}
                  style={{ strokeDasharray: `${(t * 75).toFixed(1)} ${(100 - t * 75).toFixed(1)}` }}
                />
              </svg>
              <div className={deck.knobBody} aria-hidden="true" />
              <div className={deck.knobCap} aria-hidden="true" />
              <div
                className={deck.knobDial}
                aria-hidden="true"
                style={{ transform: `rotate(${(t * 270 - 135).toFixed(1)}deg)` }}
              >
                <i className={deck.knobInd} />
              </div>
            </div>
            <div className={deck.kl} aria-hidden="true">
              {b}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---- spectrum screen (recessed well over the shared canvas) ---- */
export function StudioSpectrum() {
  return (
    <div className={deck.specWell}>
      <Spectrum bands={46} segs={30} />
    </div>
  );
}

/* ---- flat-top puck transport buttons ---- */
export function StudioTransportControls() {
  const t = useTransport();
  return (
    <div
      className={`${tr.controls}${!t.hasQueue ? ` ${tr.dim}` : ""}`}
      role="group"
      aria-label="Playback controls"
    >
      <button
        className={`${tr.puck} ${tr.puckSm}${t.shuffle ? ` ${tr.on}` : ""}`}
        title="Shuffle"
        onClick={t.toggleShuffle}
        aria-label="Shuffle"
        aria-pressed={t.shuffle}
      >
        <span className={tr.puckTop}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 7h4l9 10h5M16 7h5v5M3 17h4l3-3.4" />
          </svg>
        </span>
      </button>
      <button className={tr.puck} title="Previous" onClick={t.prev} aria-label="Previous track">
        <span className={tr.puckTop}>
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 5v14h2V5H6zm3 7 10 7V5L9 12z" />
          </svg>
        </span>
      </button>
      <button
        className={`${tr.puck} ${tr.puckPlay}`}
        title="Play / Pause"
        onClick={t.togglePlay}
        aria-label={t.isPlaying ? "Pause" : "Play"}
      >
        <span className={tr.puckTop}>
          {t.isPlaying ? (
            <svg viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </span>
      </button>
      <button className={tr.puck} title="Next" onClick={t.next} aria-label="Next track">
        <span className={tr.puckTop}>
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M18 5v14h-2V5h2zM15 12 5 5v14l10-7z" />
          </svg>
        </span>
      </button>
      <button
        className={`${tr.puck} ${tr.puckSm}${t.repeat !== "off" ? ` ${tr.on}` : ""}`}
        title="Repeat"
        onClick={t.cycleRepeat}
        aria-label={`Repeat: ${t.repeat}`}
        aria-pressed={t.repeat !== "off"}
      >
        <span className={tr.puckTop}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 9a4 4 0 0 1 4-4h9M17 5l-2-2M17 5l-2 2M20 15a4 4 0 0 1-4 4H7M7 19l2-2M7 19l2 2" />
          </svg>
        </span>
      </button>
    </div>
  );
}

/* ---- recessed seek slot ---- */
export function StudioSeek() {
  const scrub = useScrub();
  const prog = scrub.progress;
  return (
    <div className={tr.seekwrap} role="group" aria-label="Seek">
      <span className={tr.time}>{formatTime(scrub.currentTime)}</span>
      <div
        className={tr.slot}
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
        <div className={tr.slotFill} style={{ width: `${prog * 100}%` }} />
        <div className={tr.slotNub} style={{ left: `${prog * 100}%` }} />
      </div>
      <span className={`${tr.time} ${tr.timeR}`}>-{formatTime(scrub.remaining)}</span>
    </div>
  );
}
