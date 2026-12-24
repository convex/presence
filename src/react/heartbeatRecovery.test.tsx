// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ReactMutation } from "convex/react";
import useWebPresence, { type PresenceAPI } from "./index.js";
import { usePresence as useNativePresence } from "../react-native/index.js";

const backend = vi.hoisted(() => ({
  heartbeat: vi.fn<ReactMutation<PresenceAPI["heartbeat"]>>(),
  disconnect: vi.fn(async () => null),
  list: vi.fn(() => undefined),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ url: "https://test.convex.cloud" }),
  useMutation: (ref: string) =>
    ref === "heartbeat" ? backend.heartbeat : backend.disconnect,
  useQuery: backend.list,
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "native-instance" }));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove() {} }) },
}));

const api = {
  heartbeat: "heartbeat",
  list: "list",
  disconnect: "disconnect",
} as unknown as PresenceAPI;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test.each([
  { platform: "web", usePresence: useWebPresence },
  { platform: "native", usePresence: useNativePresence },
])(
  "$platform resumes scheduled heartbeats after rejection",
  async ({ usePresence }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response()),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("Authentication temporarily unavailable");
    backend.heartbeat
      .mockResolvedValueOnce({ roomToken: "first", sessionToken: "s1" })
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ roomToken: "recovered", sessionToken: "s2" });

    const interval = 10000;
    function Consumer() {
      usePresence(api, "room", "user", interval);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(<Consumer />));
      expect(backend.list).toHaveBeenLastCalledWith("list", {
        roomToken: "first",
      });
      const initialArgs = backend.heartbeat.mock.calls[0]![0];

      await act(async () => vi.advanceTimersByTimeAsync(interval));
      expect(backend.heartbeat).toHaveBeenCalledTimes(2);
      expect(backend.list).toHaveBeenLastCalledWith("list", {
        roomToken: "first",
      });

      await act(async () => vi.advanceTimersByTimeAsync(interval));
      expect(backend.heartbeat.mock.calls).toEqual([
        [initialArgs],
        [initialArgs],
        [initialArgs],
      ]);
      expect(backend.list).toHaveBeenLastCalledWith("list", {
        roomToken: "recovered",
      });
      expect(errorLog.mock.calls.flat()).toContain(failure);
    } finally {
      await act(async () => root.unmount());
    }
  },
);
