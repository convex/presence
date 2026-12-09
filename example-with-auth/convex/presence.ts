import { mutation, query, type MutationCtx } from "./_generated/server";
import { components } from "./_generated/api";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";
import { Presence } from "@convex-dev/presence";
import { getAuthUserId } from "@convex-dev/auth/server";

export const presence = new Presence(components.presence);

export const getUserId = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx) => {
    console.log("getUserId");
    return await getAuthUserId(ctx);
  },
});

const heartbeatArgs = {
  roomId: v.string(),
  userId: v.string(),
  sessionId: v.string(),
  interval: v.number(),
};

async function requirePresenceUser(ctx: MutationCtx, userId: string) {
  // Rooms in this example are open to every signed-in user.
  if ((await getAuthUserId(ctx)) !== userId) throw new Error("Unauthorized");
}

export const heartbeat = mutation({
  args: heartbeatArgs,
  handler: async (ctx, { roomId, userId, sessionId, interval }) => {
    console.log("heartbeat", roomId, userId, sessionId, interval);
    await requirePresenceUser(ctx, userId);
    return await presence.heartbeat(ctx, roomId, userId, sessionId, interval);
  },
});

export const heartbeatV2 = mutation({
  args: { ...heartbeatArgs, handle: v.optional(v.string()) },
  handler: async (ctx, { roomId, userId, sessionId, interval, handle }) => {
    await requirePresenceUser(ctx, userId);
    return await presence.heartbeatV2(
      ctx,
      roomId,
      userId,
      sessionId,
      interval,
      handle,
    );
  },
});

export const list = query({
  args: { roomToken: v.string() },
  handler: async (ctx, { roomToken }) => {
    console.log("list", roomToken);
    // Join presence state with user info.
    const presenceList = await presence.list(ctx, roomToken);
    const listWithUserInfo = await Promise.all(
      presenceList.map(async (entry) => {
        const user = await ctx.db.get("users", entry.userId as Id<"users">);
        if (!user) {
          return entry;
        }
        return {
          ...entry,
          name: user?.name,
          image: user?.image,
        };
      }),
    );
    return listWithUserInfo;
  },
});

export const disconnect = mutation({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    // Can't check auth here because it's called over http from sendBeacon.
    console.log("disconnect", sessionToken);
    return await presence.disconnect(ctx, sessionToken);
  },
});
