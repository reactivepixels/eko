import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import { PlayerApp } from "./player/PlayerApp";
import { ConnectPanel } from "./windows/ConnectPanel";
import { ManageServersPanel } from "./windows/ManageServersPanel";
import { useSubsonic } from "./subsonic/useSubsonic";
import { watchPlaylistRefresh } from "./subsonic/playlistRefresh";
import { playlistRefreshMinutes } from "./subsonic/serverList";
import { useLocal } from "./local/useLocal";
import { useUiStore } from "./store/useUiStore";
import { usePlayerStore, pauseMainPoll, resumeMainPoll } from "./store/usePlayerStore";
import { useOfflineStore, followServer } from "./offline/useOfflineStore";
import { useUpdaterStore } from "./store/useUpdaterStore";
import { restoreState, saveState, startAutosave } from "./store/persist";
import { AUDIO_EXTENSIONS } from "./audio/loader";
import "./App.css";

function App() {
  const source = useUiStore((s) => s.source);
  const connected = useSubsonic((s) => s.connected);
  const autoConnecting = useSubsonic((s) => s.autoConnecting);
  const compact = useUiStore((s) => s.compact);
  const refreshMinutes = useSubsonic(({ serverList }) =>
    playlistRefreshMinutes(serverList.servers.find((s) => s.id === serverList.activeId)),
  );

  useEffect(() => {
    if (!connected || source !== "server" || compact) return;
    return watchPlaylistRefresh(refreshMinutes, useSubsonic.getState().refreshPlaylists);
  }, [connected, source, compact, refreshMinutes]);

  useEffect(() => {
    usePlayerStore.getState().init();
    let stopAutosave = () => {};
    restoreState().finally(() => {
      usePlayerStore.getState().resyncEngine();
      stopAutosave = startAutosave();
    });

    // Silent background update check: fails gracefully if offline or no latest.json yet.
    void useUpdaterStore.getState().checkSilent();

    // Offline cache: load the entry list and subscribe to download-progress events.
    // `followServer` loads the list for the connected server now and again whenever the
    // connected server changes, including once `autoConnect` below lands.
    void useOfflineStore.getState().listenForProgress();
    const stopOfflineFollow = followServer(useSubsonic);

    void useSubsonic.getState().autoConnect();
    void useLocal.getState().autoRestore();

    const win = getCurrentWindow();
    const unlistenP = win.onDragDropEvent((event) => {
      if (event.payload.type === "drop") {
        const paths = event.payload.paths.filter((p) =>
          AUDIO_EXTENSIONS.includes(p.split(".").pop()?.toLowerCase() ?? ""),
        );
        if (paths.length) void usePlayerStore.getState().addPaths(paths);
      }
    });

    // Flush state synchronously right before the window actually closes. The autosave in
    // startAutosave() is debounced (2500ms) and its timer keeps getting reset by playback
    // ticking currentTime ~8x/sec, so it may never fire while a track is playing. Quitting
    // mid-playback silently dropped whatever changed that session (e.g. volume). This
    // guarantees the final state is always saved, regardless of the pending debounce.
    // Closing the window (red traffic light, Cmd+W) HIDES it, like Music.app: playback lives
    // in the Rust engine and carries on, and the Dock icon or Window > EKO brings the window
    // back (`show_main_window` in eko-tauri). Destroying it instead left music playing with
    // no way to reach the player again. preventDefault() runs first so a failed save can
    // never fall through to the default destroy. Needs `core:window:allow-hide`.
    const unlistenClose = win.onCloseRequested((event) => {
      event.preventDefault();
      try {
        saveState();
      } catch {
        /* never block the close on a failed save */
      }
      void win.hide().catch(() => {});
    });

    return () => {
      stopAutosave();
      stopOfflineFollow();
      void unlistenP.then((f) => f());
      void unlistenClose.then((f) => f());
    };
  }, []);

  // Keyboard shortcuts (main window). Ignored while typing in the search box.
  useEffect(() => {
    let lastVol = 0;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable))
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const p = usePlayerStore.getState();
      switch (e.key) {
        case " ":
        case "k":
        case "K":
          e.preventDefault();
          void p.togglePlay();
          break;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) void p.next();
          else p.seek(Math.min(p.duration, p.currentTime + 5));
          break;
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) void p.prev();
          else p.seek(Math.max(0, p.currentTime - 5));
          break;
        case "l":
        case "L":
          e.preventDefault();
          p.seek(Math.min(p.duration, p.currentTime + 10));
          break;
        case "j":
        case "J":
          e.preventDefault();
          p.seek(Math.max(0, p.currentTime - 10));
          break;
        case "ArrowUp":
          e.preventDefault();
          p.setVolume(Math.min(1, p.volume + 0.05));
          break;
        case "ArrowDown":
          e.preventDefault();
          p.setVolume(Math.max(0, p.volume - 0.05));
          break;
        case "n":
        case "N":
          e.preventDefault();
          void p.next();
          break;
        case "b":
        case "B":
          e.preventDefault();
          void p.prev();
          break;
        case "m":
        case "M":
          e.preventDefault();
          if (p.volume > 0) {
            lastVol = p.volume;
            p.setVolume(0);
          } else {
            p.setVolume(lastVol || 0.5);
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The mini player reads playback state straight from the Rust engine; the main window
  // only needs to handle the actions that require the playlist (next/prev/expand).
  useEffect(() => {
    const unCmd = listen<{ action: string; value?: number }>("eko:cmd", (e) => {
      const { action, value } = e.payload;
      const p = usePlayerStore.getState();
      if (action === "toggle") void p.togglePlay();
      // OS remote commands (media keys / Control Center) send explicit play & pause.
      else if (action === "play") {
        if (!p.isPlaying) void p.togglePlay();
      } else if (action === "pause") {
        if (p.isPlaying) void p.togglePlay();
      } else if (action === "stop") p.stop();
      else if (action === "prev") void p.prev();
      else if (action === "next") void p.next();
      else if (action === "seek" && typeof value === "number") p.seek(value);
      else if (action === "expand") useUiStore.getState().toggleCompact();
    });
    return () => {
      void unCmd.then((f) => f());
    };
  }, []);

  // Show the mini window / hide the main one (and back) when compact toggles.
  // Pause the main poll while in compact mode (the mini window reads engine state
  // directly from Rust); restart it when returning while a track is active.
  useEffect(() => {
    if (compact) {
      pauseMainPoll();
    } else {
      // The engine may have started, moved on or stopped while the mini player was up.
      resumeMainPoll();
    }
    void (async () => {
      try {
        const mini = await WebviewWindow.getByLabel("mini");
        const main = getCurrentWindow();
        if (compact) {
          await mini?.show();
          await mini?.setFocus();
          await main.hide();
        } else {
          await mini?.hide();
          await main.show();
        }
      } catch {
        /* ignore */
      }
    })();
  }, [compact]);

  return (
    <>
      <PlayerApp />
      {/* Not while the launch-time connect is still trying (it retries for ~30s): the form
          would be blank and invites retyping a server we already have. */}
      {source === "server" && !connected && !autoConnecting && <ConnectPanel />}
      <ManageServersPanel />
    </>
  );
}

export default App;
