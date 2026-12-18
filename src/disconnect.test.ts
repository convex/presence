/// <reference types="vite/client" />
import batchWorker from "@convex-dev/batch-worker/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./component/_generated/api.js";
import schema from "./component/schema.js";

afterEach(() => {
  vi.useRealTimers();
});

test("disconnect reuses the matched token and leaves sibling sessions online", async () => {
  vi.useFakeTimers();
  const modules = import.meta.glob("./component/**/*.ts");
  const t = convexTest({ schema, modules, transactionLimits: true });
  batchWorker.register(t, "batchWorker");
  const member = { roomId: "room", userId: "user" };
  const first = await t.mutation(api.public.heartbeat, {
    ...member,
    sessionId: "first",
  });
  const second = await t.mutation(api.public.heartbeat, {
    ...member,
    sessionId: "second",
  });

  function disconnect(sessionToken: string) {
    return t.mutation(async (ctx) => {
      const result = await ctx.runMutation(api.public.disconnect, {
        sessionToken,
      });
      expect(result).toBeNull();
      const metrics = await ctx.meta.getTransactionMetrics();
      return {
        queries: metrics.databaseQueries.used,
        reads: metrics.documentsRead.used,
        writes: metrics.documentsWritten.used,
      };
    });
  }

  const withSibling = await disconnect(first.sessionToken);
  const repeated = await disconnect(first.sessionToken);
  await t.run(async ({ db }) => {
    expect(await db.query("sessions").collect()).toMatchObject([
      { sessionId: "second" },
    ]);
    expect(await db.query("sessionTokens").collect()).toMatchObject([
      { sessionId: "second", token: second.sessionToken },
    ]);
    expect(await db.query("presence").unique()).toMatchObject({
      online: true,
      lastDisconnected: 0,
    });
  });

  const lastTab = await disconnect(second.sessionToken);
  await t.run(async ({ db }) => {
    expect(await db.query("sessions").first()).toBeNull();
    expect(await db.query("sessionTokens").first()).toBeNull();
    expect(await db.query("presence").unique()).toMatchObject({
      online: false,
      lastDisconnected: Date.now(),
    });
  });
  expect({ withSibling, repeated, lastTab }).toEqual({
    withSibling: { queries: 3, reads: 5, writes: 2 },
    repeated: { queries: 1, reads: 0, writes: 0 },
    lastTab: { queries: 4, reads: 6, writes: 3 },
  });
});
