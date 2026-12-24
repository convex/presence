import component from "@convex-dev/presence/test";
import { defineTestApp } from "convex-test";
import { afterEach, assert, expect, test, vi } from "vitest";
import { heartbeatV2 } from "./presence.js";
import schema from "./schema.js";

const { api, createTest } = defineTestApp({
  schema,
  components: { presence: component },
}).defineModules({ presence: { heartbeatV2 } });

afterEach(() => {
  vi.useRealTimers();
});

test("renewing a presence session requires the owner's identity", async () => {
  vi.useFakeTimers();
  const t = createTest();
  const owner = t.withIdentity({ subject: "alice|auth-session-a" });
  const otherUser = t.withIdentity({ subject: "bob|auth-session-b" });
  const heartbeat = api.presence.heartbeatV2;
  const args = {
    userId: "alice",
    roomId: "room",
    sessionId: "tab",
    interval: 1000,
  };

  const handshake = await owner.mutation(heartbeat, args);
  assert.isNotNull(handshake);
  const renewal = { ...args, handle: handshake.handle };
  await expect(otherUser.mutation(heartbeat, renewal)).rejects.toThrow(
    "Unauthorized",
  );
  await expect(t.mutation(heartbeat, renewal)).rejects.toThrow("Unauthorized");
  expect(await owner.mutation(heartbeat, renewal)).toBeNull();
});
