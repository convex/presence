// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import useWebPresence, { type PresenceAPI } from "./index.js";
import { usePresence as useNativePresence } from "../react-native/index.js";
import type { HeartbeatV2 } from "./useHeartbeatTransport.js";

type Args = {
  roomId: string;
  userId: string;
  sessionId: string;
  interval: number;
  handle?: string;
};
type Handshake = { handle: string; sessionToken: string; roomToken: string };

const fake = vi.hoisted(() => ({
  client: { url: "https://a.convex.cloud" },
  otherClient: { url: "https://b.convex.cloud" },
  otherList: vi.fn(),
  otherDisconnect: vi.fn(async (_args: { sessionToken: string }) => null),
  listener: undefined as ((state: string) => void) | undefined,
  secondClient: false,
  legacy: vi.fn<(args: Args) => Promise<Omit<Handshake, "handle">>>(),
  v2: vi.fn<(args: Args) => Promise<Handshake | null>>(),
  otherV2: vi.fn<(args: Args) => Promise<Handshake | null>>(),
  disconnect: vi.fn(async (_args: { sessionToken: string }) => null),
  list: vi.fn(),
  post: vi.fn(async (_url: string, _init: RequestInit) => ({})),
}));

vi.mock("convex/react", () => ({
  useConvex: () => (fake.secondClient ? fake.otherClient : fake.client),
  useMutation: (ref: string) => {
    if (ref === "v1") return fake.legacy;
    if (ref === "v2") return fake.secondClient ? fake.otherV2 : fake.v2;
    if (ref === "other") return fake.otherV2;
    if (ref === "presence:disconnect" || ref === "other:leave")
      return fake.secondClient ? fake.otherDisconnect : fake.disconnect;
    throw new Error("Unexpected function reference " + ref);
  },
  useQuery: (ref: string, args: unknown) =>
    (fake.secondClient ? fake.otherList : fake.list)(ref, args),
}));

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      fake.listener = listener;
      return {
        remove: () => {
          fake.listener = undefined;
        },
      };
    },
  },
}));

// A generated api Proxy can synthesize arbitrary properties. Enforce explicit
// selection by rejecting every property except the three V1 references.
const api = new Proxy(
  { heartbeat: "v1", list: "list", disconnect: "presence:disconnect" },
  {
    get(target, key) {
      if (!(key in target))
        throw new Error("Unexpected access: " + String(key));
      return Reflect.get(target, key);
    },
  },
) as unknown as PresenceAPI;
const otherApi = {
  ...api,
  disconnect: "other:leave",
  list: "other:roster",
} as unknown as PresenceAPI;
const v2 = "v2" as unknown as HeartbeatV2;
const other = "other" as unknown as HeartbeatV2;
const first = {
  roomToken: "room-token",
  sessionToken: "session-1",
  handle: "h1",
};
const second = {
  roomToken: "room-token",
  sessionToken: "session-2",
  handle: "h2",
};
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.resetAllMocks();
  fake.secondClient = false;
  fake.listener = undefined;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", fake.post);
  fake.legacy.mockResolvedValue({
    roomToken: "room-token",
    sessionToken: "old-token",
  });
  fake.v2.mockResolvedValue(null);
  fake.otherV2.mockResolvedValue(second);
  fake.post.mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = () => act(async () => vi.advanceTimersByTimeAsync(100));
const platforms = [
  { name: "web", useHook: useWebPresence },
  { name: "native", useHook: useNativePresence },
];

for (const { name, useHook } of platforms) {
  function Consumer({
    endpoint,
    room = "room",
    functions = api,
  }: {
    endpoint?: HeartbeatV2;
    room?: string;
    functions?: PresenceAPI;
  }) {
    useHook(
      functions,
      room,
      "member",
      endpoint ? { interval: 100, heartbeatV2: endpoint } : 100,
    );
    return null;
  }

  test(
    name + " accepts the legacy fifth URL when no interval is supplied",
    async () => {
      function Legacy() {
        useHook(
          api,
          "room",
          "member",
          undefined,
          "https://override.convex.cloud",
        );
        return null;
      }
      const root = createRoot(document.createElement("div"));
      const beacon = vi.fn((_url: string, _body: Blob) => true);
      vi.stubGlobal("navigator", { sendBeacon: beacon });
      await act(async () => root.render(<Legacy />));
      expect(fake.legacy.mock.calls[0]![0].interval).toBe(10000);
      expect(fake.v2).not.toHaveBeenCalled();
      if (name === "web") {
        window.dispatchEvent(new Event("beforeunload"));
        expect(beacon.mock.calls[0]![0]).toBe(
          "https://override.convex.cloud/api/mutation",
        );
      }
      await act(async () => root.unmount());
      if (name === "native")
        expect(fake.post.mock.calls[0]![0]).toBe(
          "https://override.convex.cloud/api/mutation",
        );
    },
  );

  function expectCleanup(sessionToken: string) {
    if (name === "web") {
      expect(fake.disconnect).toHaveBeenCalledWith({ sessionToken });
    } else {
      expect(fake.post).toHaveBeenCalledOnce();
      expect(JSON.parse(fake.post.mock.calls[0]![1].body as string)).toEqual({
        path: "presence:disconnect",
        args: { sessionToken },
      });
    }
  }

  test(
    name +
      " uses the authorized V2 mutation for an initial handshake, resume and stale-handle repair",
    async () => {
      const root = createRoot(document.createElement("div"));
      fake.v2
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(second);
      await act(async () => root.render(<Consumer endpoint={v2} />));
      const initial = fake.v2.mock.calls[0]![0];
      expect(initial).toEqual({
        roomId: "room",
        userId: "member",
        sessionId: expect.any(String),
        interval: 100,
      });
      await tick();
      await tick();
      await tick();
      expect(fake.v2.mock.calls.map(([args]) => args)).toEqual([
        initial,
        { ...initial, handle: "h1" },
        { ...initial, handle: "h1" },
        { ...initial, handle: "h2" },
      ]);
      expect(fake.list).toHaveBeenCalledWith("list", {
        roomToken: "room-token",
      });
      expect(fake.legacy).not.toHaveBeenCalled();
      await act(async () => root.unmount());
      expectCleanup("session-2");
    },
  );

  test(name + " uses only V1 without an explicit V2 function", async () => {
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Consumer />));
    await tick();
    expect(fake.legacy).toHaveBeenCalledTimes(2);
    expect(fake.legacy.mock.calls.every(([args]) => !("handle" in args))).toBe(
      true,
    );
    expect(fake.v2).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    expectCleanup("old-token");
  });

  test(name + " waits for its next heartbeat after a V2 error", async () => {
    const root = createRoot(document.createElement("div"));
    const error = new Error("Authorization temporarily denied");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.v2.mockRejectedValueOnce(error).mockResolvedValueOnce(first);
    await act(async () => root.render(<Consumer endpoint={v2} />));
    expect(fake.v2).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("Presence heartbeat failed", error);
    expect(fake.legacy).not.toHaveBeenCalled();
    await tick();
    expect(fake.v2.mock.calls.map(([args]) => args.handle)).toEqual([
      undefined,
      undefined,
    ]);
    await act(async () => root.unmount());
    expectCleanup("session-1");
  });

  test(
    name + " starts a new handshake after changing endpoint or room",
    async () => {
      const root = createRoot(document.createElement("div"));
      fake.v2.mockResolvedValueOnce(first);
      await act(async () => root.render(<Consumer endpoint={v2} />));
      await act(async () => root.render(<Consumer endpoint={other} />));
      await tick();
      await act(async () =>
        root.render(<Consumer endpoint={other} room="new-room" />),
      );
      expect(
        fake.otherV2.mock.calls.map(([args]) => [args.roomId, args.handle]),
      ).toEqual([
        ["room", undefined],
        ["room", "h2"],
        ["new-room", undefined],
      ]);
      await act(async () => root.unmount());
    },
  );

  test(
    name + " keeps a pending handshake single-flight across interval ticks",
    async () => {
      const root = createRoot(document.createElement("div"));
      let resolveHandshake!: (result: Handshake) => void;
      fake.v2.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveHandshake = resolve;
          }),
      );
      await act(async () => root.render(<Consumer endpoint={v2} />));
      await tick();
      await tick();
      expect(fake.v2).toHaveBeenCalledOnce();
      await act(async () => resolveHandshake(first));
      expect(fake.v2.mock.calls.map(([args]) => args.handle)).toEqual([
        undefined,
        "h1",
      ]);
      await act(async () => root.unmount());
      expectCleanup("session-1");
    },
  );

  test(
    name + " routes a late handshake to the original client's cleanup",
    async () => {
      const root = createRoot(document.createElement("div"));
      let resolveFirst!: (value: Handshake) => void;
      fake.v2.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      );
      fake.otherV2.mockResolvedValueOnce({ ...second, roomToken: "B-room" });
      await act(async () => root.render(<Consumer endpoint={v2} />));
      fake.secondClient = true;
      await act(async () =>
        root.render(<Consumer functions={otherApi} endpoint={v2} />),
      );
      expect(fake.otherV2).not.toHaveBeenCalled();
      await act(async () => resolveFirst({ ...first, roomToken: "A-room" }));
      expect(fake.otherV2).toHaveBeenCalledOnce();
      expect(fake.otherList).not.toHaveBeenCalledWith("other:roster", {
        roomToken: "A-room",
      });
      expect(fake.otherList).toHaveBeenCalledWith("other:roster", {
        roomToken: "B-room",
      });
      expect(fake.otherDisconnect).not.toHaveBeenCalled();
      if (name === "web") {
        expect(fake.disconnect.mock.calls).toEqual([
          [{ sessionToken: "session-1" }],
        ]);
      } else {
        expect(
          fake.post.mock.calls.map(([url, init]) => [
            url,
            JSON.parse(init.body as string),
          ]),
        ).toEqual([
          [
            "https://a.convex.cloud/api/mutation",
            {
              path: "presence:disconnect",
              args: { sessionToken: "session-1" },
            },
          ],
        ]);
      }
      await act(async () => root.unmount());
    },
  );

  test(
    name +
      " confines list and disconnect tokens to the client and endpoint that issued them",
    async () => {
      const root = createRoot(document.createElement("div"));
      const beacon = vi.fn((_url: string, _body: Blob) => true);
      vi.stubGlobal("navigator", { sendBeacon: beacon });
      fake.v2.mockResolvedValueOnce({ ...first, roomToken: "A-room" });
      let complete!: (value: Handshake) => void;
      fake.otherV2.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      );
      await act(async () => root.render(<Consumer endpoint={v2} />));
      expect(fake.list).toHaveBeenCalledWith("list", { roomToken: "A-room" });

      fake.secondClient = true;
      await act(async () =>
        root.render(<Consumer functions={otherApi} endpoint={v2} />),
      );
      expect(fake.otherV2.mock.calls[0]![0]).not.toHaveProperty("handle");
      expect(fake.v2.mock.calls[0]![0].sessionId).not.toEqual(
        fake.otherV2.mock.calls[0]![0].sessionId,
      );
      expect(
        fake.otherList.mock.calls.every(([, args]) => args === "skip"),
      ).toBe(true);
      if (name === "web") {
        expect(fake.disconnect.mock.calls).toEqual([
          [{ sessionToken: "session-1" }],
        ]);
        window.dispatchEvent(new Event("beforeunload"));
        expect(beacon).not.toHaveBeenCalled();
      } else {
        expect(
          fake.post.mock.calls.map(([url, init]) => [
            url,
            JSON.parse(init.body as string),
          ]),
        ).toEqual([
          [
            "https://a.convex.cloud/api/mutation",
            {
              path: "presence:disconnect",
              args: { sessionToken: "session-1" },
            },
          ],
        ]);
        act(() => fake.listener?.("background"));
        expect(fake.post).toHaveBeenCalledOnce();
      }
      expect(fake.otherDisconnect).not.toHaveBeenCalled();
      await act(async () => complete({ ...second, roomToken: "B-room" }));
      expect(fake.otherList).toHaveBeenCalledWith("other:roster", {
        roomToken: "B-room",
      });
      expect(fake.otherList).not.toHaveBeenCalledWith("other:roster", {
        roomToken: "A-room",
      });
      if (name === "web") {
        window.dispatchEvent(new Event("beforeunload"));
        expect(beacon.mock.calls[0]![0]).toBe(
          "https://b.convex.cloud/api/mutation",
        );
        expect(JSON.parse(await beacon.mock.calls[0]![1].text())).toEqual({
          path: "other:leave",
          args: { sessionToken: "session-2" },
        });
      }
      await act(async () => root.unmount());
      if (name === "web")
        expect(fake.otherDisconnect.mock.calls).toEqual([
          [{ sessionToken: "session-2" }],
        ]);
      else
        expect(
          fake.post.mock.calls.map(([url, init]) => [
            url,
            JSON.parse(init.body as string),
          ]),
        ).toEqual([
          [
            "https://a.convex.cloud/api/mutation",
            {
              path: "presence:disconnect",
              args: { sessionToken: "session-1" },
            },
          ],
          [
            "https://b.convex.cloud/api/mutation",
            { path: "other:leave", args: { sessionToken: "session-2" } },
          ],
        ]);
    },
  );
}
