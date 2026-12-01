/**
 * AetherShell: the "Aether" preset's Shell.
 *
 * Aether shares Porcelain's chassis (top bar / sidebar / library / queue, token-skinned by
 * `./aether.css`) and renders the generic slot-composed deck + transport. With `skin === "aether"`
 * active, the Slot resolver fills each slot with Aether's soft-neumorphic variant (ticked knob,
 * two-part faders, round transport, accent seek/meter). Aether renders only its own variants — the
 * cross-skin Customize picker that could swap a slot to another skin's variant was removed.
 *
 * Importing this pulls in `aether.css`.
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
import "./aether.css";

export function AetherShell() {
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
