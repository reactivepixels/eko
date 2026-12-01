/**
 * StudioShell: the Studio theme's Shell.
 *
 * Studio now follows the unified model: ONE shared anatomy (TopBar / Sidebar / Library + the generic
 * slot-composed DeckShell / TransportShell), restyled by Studio's tokens (`studio-tokens.css`) and its
 * per-slot control VARIANTS (arc-gauge knobs, pucks, LED meter, see ./variants.tsx,
 * registered in src/skin/registerVariants.ts). A skin changes material only; the feature set + layout are shared.
 * Studio's former bespoke deck/transport/chrome components are retired.
 */
import { useUiStore } from "../../store/useUiStore";
import { useMusicSource } from "../../hooks/useMusicSource";
import { TopBar } from "../../player/TopBar";
import { Sidebar } from "../../player/Sidebar";
import { LibraryView } from "../../player/LibraryView";
import { DeckShell } from "../../player/DeckShell";
import { TransportShell } from "../../player/TransportShell";
import { QueuePanel } from "../../player/QueuePanel";
import { LyricsPanel } from "../../player/LyricsPanel";
import "./studio-tokens.css";

export function StudioShell() {
  const playerView = useUiStore((s) => s.playerView);
  const setPlayerView = useUiStore((s) => s.setPlayerView);
  const libSection = useUiStore((s) => s.libSection);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const toggleLyrics = useUiStore((s) => s.toggleLyrics);
  const count = useMusicSource().albumCount;

  return (
    <>
      <TopBar />
      <Sidebar />
      <main className="main">
        <div className="main-head">
          <div className="viewseg" role="group" aria-label="Main view">
            <b
              className={playerView === "library" ? "on" : ""}
              onClick={() => setPlayerView("library")}
              role="button"
              tabIndex={0}
              aria-pressed={playerView === "library"}
              onKeyDown={(e) =>
                e.key === "Enter" || e.key === " " ? setPlayerView("library") : undefined
              }
            >
              Library
            </b>
            <b
              className={playerView === "deck" ? "on" : ""}
              onClick={() => setPlayerView("deck")}
              role="button"
              tabIndex={0}
              aria-pressed={playerView === "deck"}
              onKeyDown={(e) =>
                e.key === "Enter" || e.key === " " ? setPlayerView("deck") : undefined
              }
            >
              Now Playing
            </b>
          </div>
          {playerView === "library" && libSection === "albums" && (
            <span className="count">{count} albums</span>
          )}
          <div className="spacer" />
        </div>
        {playerView === "library" ? <LibraryView /> : <DeckShell />}
      </main>
      <TransportShell />
      <QueuePanel />
      {lyricsOpen && <LyricsPanel onClose={toggleLyrics} />}
    </>
  );
}
