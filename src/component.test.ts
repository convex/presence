/// <reference types="vite/client" />
import batchWorker from "@convex-dev/batch-worker/test";
import { anyApi, type ApiFromModules } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as publicFunctions from "./component/public.js";
import schema from "./component/schema.js";

const modules = import.meta.glob("./component/**/*.ts");
const componentApi = (
  anyApi as unknown as ApiFromModules<{ public: typeof publicFunctions }>
).public;

function initComponentTest() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  batchWorker.register(t, "batchWorker");
  return t;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("a legacy scheduled disconnect removes a deadline-less session", async () => {
  const t = initComponentTest();
  await t.run(async (ctx) => {
    await ctx.db.insert("presence", {
      roomId: "room1",
      userId: "user1",
      online: true,
      lastDisconnected: 0,
    });
    await ctx.db.insert("sessions", {
      roomId: "room1",
      userId: "user1",
      sessionId: "session1",
    });
    await ctx.db.insert("sessionTokens", {
      sessionId: "session1",
      token: "legacy-token",
    });
  });

  await t.mutation(componentApi.disconnect, {
    sessionToken: "legacy-token",
    scheduled: true,
  });

  await t.run(async (ctx) => {
    expect(await ctx.db.query("sessions").first()).toBeNull();
    expect(await ctx.db.query("sessionTokens").first()).toBeNull();
    expect(await ctx.db.query("presence").first()).toMatchObject({
      online: false,
    });
  });
});

test("a legacy scheduled disconnect ignores a migrated session", async () => {
  const t = initComponentTest();
  const { sessionToken } = await t.mutation(componentApi.heartbeat, {
    roomId: "room1",
    userId: "user1",
    sessionId: "session1",
    interval: 1000,
  });

  await t.mutation(componentApi.disconnect, {
    sessionToken,
    scheduled: true,
  });

  await t.run(async (ctx) => {
    expect(await ctx.db.query("sessions").first()).not.toBeNull();
    expect(await ctx.db.query("sessionTokens").first()).not.toBeNull();
    expect(await ctx.db.query("presence").first()).toMatchObject({
      online: true,
    });
  });
});

const heartbeatArgs = {
  roomId: "room1",
  userId: "user1",
  sessionId: "session1",
  interval: 10000,
};

test("a steady renewal uses one lookup and one write", async () => {
  const t = initComponentTest();
  const joined = await t.mutation(componentApi.heartbeatV2, heartbeatArgs);
  expect(joined).not.toBeNull();

  async function measureRepeat(handle?: string) {
    vi.setSystemTime(Date.now() + heartbeatArgs.interval);
    return await t.mutation(async (ctx) => {
      if (handle === undefined) {
        await ctx.runMutation(componentApi.heartbeat, heartbeatArgs);
      } else {
        await ctx.runMutation(componentApi.heartbeatV2, {
          ...heartbeatArgs,
          handle,
        });
      }
      const metrics = await ctx.meta.getTransactionMetrics();
      return {
        queries: metrics.databaseQueries.used,
        reads: metrics.documentsRead.used,
        writes: metrics.documentsWritten.used,
      };
    });
  }

  expect(await measureRepeat()).toEqual({ queries: 4, reads: 5, writes: 1 });
  expect(await measureRepeat(joined!.handle)).toEqual({
    queries: 1,
    reads: 2,
    writes: 1,
  });
});

test("shortening the renewal interval wakes the worker for the new deadline", async () => {
  const t = initComponentTest();
  const first = await t.mutation(componentApi.heartbeatV2, heartbeatArgs);
  expect(first).not.toBeNull();
  // Let the worker go idle until the original 25-second deadline.
  vi.advanceTimersByTime(1000);
  await t.finishInProgressScheduledFunctions();
  expect(
    await t.mutation(componentApi.heartbeatV2, {
      ...heartbeatArgs,
      handle: first!.handle,
      interval: 400,
    }),
  ).toBeNull();
  const list = () =>
    t.query(componentApi.list, { roomToken: first!.roomToken });
  vi.advanceTimersByTime(999);
  await t.finishInProgressScheduledFunctions();
  expect(await list()).toMatchObject([{ online: true }]);
  vi.advanceTimersByTime(1);
  await t.finishInProgressScheduledFunctions();
  expect(await list()).toMatchObject([{ online: false }]);
});

test("a stale handle rejoins in one call and a different session's handle cannot renew it", async () => {
  const t = initComponentTest();
  const first = await t.mutation(componentApi.heartbeatV2, heartbeatArgs);
  expect(first).not.toBeNull();
  await t.mutation(componentApi.disconnect, {
    sessionToken: first!.sessionToken,
  });
  const next = await t.mutation(componentApi.heartbeatV2, {
    ...heartbeatArgs,
    handle: first!.handle,
  });
  expect(next).not.toBeNull();
  expect(next?.roomToken).toBe(first!.roomToken);
  expect(next?.sessionToken).not.toBe(first!.sessionToken);
  expect(next?.handle).not.toBe(first!.handle);

  const sibling = await t.mutation(componentApi.heartbeatV2, {
    ...heartbeatArgs,
    sessionId: "second-tab",
    handle: next!.handle,
  });
  expect(sibling).not.toBeNull();
  expect(sibling?.handle).not.toBe(next!.handle);
  expect(
    await t.mutation(componentApi.heartbeatV2, {
      ...heartbeatArgs,
      handle: sibling!.handle,
    }),
  ).toEqual(next);
  await expect(
    t.mutation(componentApi.heartbeatV2, {
      ...heartbeatArgs,
      userId: "different",
      handle: next!.handle,
    }),
  ).rejects.toThrow("must be unique");
});
