/// <reference types="vite/client" />
import batchWorker from "@convex-dev/batch-worker/test";
import { convexTest } from "convex-test";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./component/_generated/api.js";
import type { MutationCtx } from "./component/_generated/server.js";
import schema from "./component/schema.js";

function setup() {
  const modules = import.meta.glob("./component/**/*.ts");
  const t = convexTest({ schema, modules, transactionLimits: true });
  batchWorker.register(t, "batchWorker");
  return t;
}

async function seedMember(
  ctx: MutationCtx,
  roomId: string,
  userId: string,
  sessions: [string, number?][],
) {
  await ctx.db.insert("presence", {
    roomId,
    userId,
    online: true,
    lastDisconnected: 0,
  });
  for (const [sessionId, deadline] of sessions) {
    await ctx.db.insert("sessions", { roomId, userId, sessionId, deadline });
    await ctx.db.insert("sessionTokens", { sessionId, token: sessionId });
  }
}

async function nextBatch(t: ReturnType<typeof setup>) {
  const work = await t.query(internal.public.getExpiredSessions, {
    name: "disconnect",
  });
  assert(work.kind === "work");
  return work.batch.sessionIds;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("expiry rechecks the snapshot and updates each exact room and user", async () => {
  const t = setup();
  const now = Date.now();
  await t.run(async (ctx) => {
    await seedMember(ctx, "a:b", "c", [["first", now]]);
    await seedMember(ctx, "a", "b:c", [["second", now]]);
    await seedMember(ctx, "a:b", "b:c", [["third", now]]);
    await seedMember(ctx, "other", "user", [["legacy"]]);
    await seedMember(ctx, "a", "c", [
      ["renewed", now],
      ["gone", now],
      ["expired", now],
    ]);
  });
  const batch = await nextBatch(t);
  await t.mutation(api.public.heartbeat, {
    roomId: "a",
    userId: "c",
    sessionId: "renewed",
    interval: 400,
  });
  await t.mutation(api.public.disconnect, { sessionToken: "gone" });
  await t.mutation(internal.public.disconnectExpired, {
    sessionIds: [...batch, ...batch],
  });

  await t.run(async (ctx) => {
    const sessions = await ctx.db.query("sessions").collect();
    expect(sessions.map((s) => [s.sessionId, s.deadline]).sort()).toEqual([
      ["legacy", now + 25000],
      ["renewed", now + 1000],
    ]);
    const tokens = await ctx.db.query("sessionTokens").collect();
    expect(tokens.map((t) => t.sessionId).sort()).toEqual([
      "legacy",
      "renewed",
    ]);
    const members = await ctx.db.query("presence").collect();
    expect(members).toHaveLength(5);
    expect(
      members.map((m) => [m.roomId, m.userId, m.online, m.lastDisconnected]),
    ).toEqual(
      expect.arrayContaining([
        ["a:b", "c", false, now],
        ["a", "b:c", false, now],
        ["a:b", "b:c", false, now],
        ["other", "user", true, 0],
        ["a", "c", true, 0],
      ]),
    );
  });
});

test("a member stays online until the worker processes the last batch", async () => {
  const t = setup();
  await t.run((ctx) =>
    seedMember(
      ctx,
      "room",
      "user",
      Array.from({ length: 65 }, (_, i) => [String(i), Date.now()]),
    ),
  );
  for (const size of [64, 1]) {
    const sessionIds = await nextBatch(t);
    expect(sessionIds).toHaveLength(size);
    await t.mutation(internal.public.disconnectExpired, { sessionIds });
    const members = await t.query(api.public.listRoom, { roomId: "room" });
    expect(members).toMatchObject([{ online: size === 64 }]);
  }
});

test.each([
  { members: 1, queries: 130, reads: 258, writes: 129 },
  { members: 64, queries: 256, reads: 384, writes: 192 },
])(
  "expiry of 64 sessions across $members members uses $queries queries",
  async ({ members, queries, reads, writes }) => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let user = 0; user < members; user++) {
        await seedMember(
          ctx,
          "room",
          String(user),
          Array.from({ length: 64 / members }, (_, tab) => [
            `${user}-${tab}`,
            Date.now(),
          ]),
        );
      }
    });
    const sessionIds = await nextBatch(t);
    const metrics = await t.mutation(async (ctx) => {
      await ctx.runMutation(internal.public.disconnectExpired, { sessionIds });
      return await ctx.meta.getTransactionMetrics();
    });
    expect(metrics.databaseQueries.used).toBe(queries);
    expect(metrics.documentsRead.used).toBe(reads);
    expect(metrics.documentsWritten.used).toBe(writes);
  },
);
