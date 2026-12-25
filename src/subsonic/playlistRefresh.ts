/** Only the main window owns the timer. Closing it hides it while playback continues. */
export function watchPlaylistRefresh(refresh: () => void) {
  let timer: ReturnType<typeof setInterval> | undefined;
  function schedule() {
    clearInterval(timer);
    if (!document.hidden) timer = setInterval(refresh, 5 * 60_000);
  }

  function onReturn() {
    schedule();
    if (!document.hidden) refresh();
  }

  schedule();
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("focus", onReturn);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("focus", onReturn);
  };
}
