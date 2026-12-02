/**
 * Unit tests for launch-time connecting in `useSubsonic`: `autoConnect`'s transport-error
 * retry, and `addAndConnect` not duplicating a server we already have.
 *
 * Context: on the first launch after an update macOS re-asks for Local Network access and
 * blocks LAN traffic until the user clicks Allow. The startup connect then failed once, the
 * blank connect form appeared, and retyping the server saved it a second time. The
 * IPC wrappers are mocked, so there is no Tauri and no socket; timers are faked so the
 * 1s/2s/4s/8s/15s backoff runs instantly.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { setConfig, ping, getAlbums, getPlaylists, invoke } = vi.hoisted(() => ({
  setConfig: vi.fn(),
  ping: vi.fn(),
  getAlbums: vi.fn(),
  getPlaylists: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("./nativeSubsonic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./nativeSubsonic")>()),
  setConfig,
  ping,
  getAlbums,
  getPlaylists,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const { useSubsonic, isTransportError } = await import("./useSubsonic");

const TRANSPORT = new Error("error sending request");
const AUTH = new Error("Wrong username or password.");

/** A Map-backed `localStorage`: the vitest environment is `node`. */
function stubLocalStorage() {
  const m = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  });
}

const SERVER = { id: "s1", name: "Home", baseUrl: "http://192.168.1.10:4533", username: "rod" };

function saveServer() {
  localStorage.setItem("eko.servers", JSON.stringify([SERVER]));
  localStorage.setItem("eko.servers.active", SERVER.id);
}

function storedServers(): unknown[] {
  return JSON.parse(localStorage.getItem("eko.servers") ?? "[]");
}

beforeEach(() => {
  vi.useFakeTimers();
  stubLocalStorage();
  setConfig.mockReset().mockResolvedValue(undefined);
  ping.mockReset().mockResolvedValue(undefined);
  getAlbums.mockReset().mockResolvedValue([]);
  getPlaylists.mockReset().mockResolvedValue([]);
  invoke
    .mockReset()
    .mockImplementation(async (cmd: string) => (cmd === "secret_get" ? "pw" : null));
  useSubsonic.setState({ connected: false, status: "idle", error: null, autoConnecting: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("isTransportError", () => {
  it("recognises reachability failures but not auth failures", () => {
    expect(isTransportError(TRANSPORT)).toBe(true);
    expect(isTransportError(new Error("Load failed"))).toBe(true);
    expect(isTransportError("connection refused")).toBe(true);
    expect(isTransportError(AUTH)).toBe(false);
    expect(isTransportError(new Error("HTTP 401"))).toBe(false);
  });
});

describe("autoConnect retry", () => {
  it("retries a transport failure and connects once the network is allowed", async () => {
    saveServer();
    ping.mockRejectedValueOnce(TRANSPORT).mockRejectedValueOnce(TRANSPORT);

    const done = useSubsonic.getState().autoConnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(ping).toHaveBeenCalledTimes(1);
    // The blank form must stay hidden while we are still trying.
    expect(useSubsonic.getState().autoConnecting).toBe(true);

    await vi.advanceTimersByTimeAsync(1000);
    expect(ping).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    await done;

    expect(ping).toHaveBeenCalledTimes(3);
    const s = useSubsonic.getState();
    expect(s.connected).toBe(true);
    expect(s.autoConnecting).toBe(false);
  });

  it("gives up after the backoff is used up and reports the error", async () => {
    saveServer();
    ping.mockRejectedValue(TRANSPORT);

    const done = useSubsonic.getState().autoConnect();
    await vi.advanceTimersByTimeAsync(30_000);
    await done;

    // One first attempt plus one per delay.
    expect(ping).toHaveBeenCalledTimes(6);
    const s = useSubsonic.getState();
    expect(s.connected).toBe(false);
    expect(s.status).toBe("error");
    expect(s.autoConnecting).toBe(false);
  });

  it("does not retry an auth failure", async () => {
    saveServer();
    ping.mockRejectedValue(AUTH);

    const done = useSubsonic.getState().autoConnect();
    await vi.advanceTimersByTimeAsync(30_000);
    await done;

    expect(ping).toHaveBeenCalledTimes(1);
    expect(useSubsonic.getState().error).toBe("Wrong username or password.");
    expect(useSubsonic.getState().autoConnecting).toBe(false);
  });

  it("stops retrying once the user connects something else meanwhile", async () => {
    saveServer();
    ping.mockRejectedValueOnce(TRANSPORT);

    const done = useSubsonic.getState().autoConnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(ping).toHaveBeenCalledTimes(1);

    // The user connects manually while the retry delay is running.
    await useSubsonic
      .getState()
      .connect({ baseUrl: "http://other:4533", username: "u", password: "p" });
    expect(ping).toHaveBeenCalledTimes(2);

    ping.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    await done;

    expect(ping).not.toHaveBeenCalled();
    expect(useSubsonic.getState().config?.baseUrl).toBe("http://other:4533");
    expect(useSubsonic.getState().autoConnecting).toBe(false);
  });

  it("clears autoConnecting straight away when there is no saved server", async () => {
    await useSubsonic.getState().autoConnect();
    expect(ping).not.toHaveBeenCalled();
    expect(useSubsonic.getState().autoConnecting).toBe(false);
  });
});

describe("addAndConnect duplicates", () => {
  it("refreshes the matching saved server instead of adding a new entry", async () => {
    saveServer();
    // Same server, retyped with a trailing slash and a different host case.
    const ok = await useSubsonic.getState().addAndConnect(undefined, {
      baseUrl: "HTTP://192.168.1.10:4533/",
      username: "rod",
      password: "new",
    });

    expect(ok).toBe(true);
    expect(storedServers()).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith("secret_set", { key: "navidrome-s1", value: "new" });
    expect(localStorage.getItem("eko.servers.active")).toBe("s1");
    expect(useSubsonic.getState().serverList.servers).toHaveLength(1);
  });

  it("still adds a genuinely different server", async () => {
    saveServer();
    const ok = await useSubsonic.getState().addAndConnect("Office", {
      baseUrl: "http://10.0.0.5:4533",
      username: "rod",
      password: "pw",
    });

    expect(ok).toBe(true);
    expect(storedServers()).toHaveLength(2);
  });

  it("treats the same URL with a different username as a new server", async () => {
    saveServer();
    await useSubsonic
      .getState()
      .addAndConnect(undefined, { baseUrl: SERVER.baseUrl, username: "guest", password: "pw" });

    expect(storedServers()).toHaveLength(2);
  });
});
