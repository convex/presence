"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery, useMutation, useConvex } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  resolvePresenceOptions,
  type Heartbeat,
  type PresenceOptions,
} from "./useHeartbeatTransport.js";
export type { PresenceOptions } from "./useHeartbeatTransport.js";
import { usePresenceSession } from "./usePresenceSession.js";

const createSessionId = () => crypto.randomUUID();

// Interface in your Convex app /convex directory that implements these
// functions by calling into the presence component, e.g., like this:
//
// export const presence = new Presence(components.presence);
//
// export const heartbeat = mutation({
//   args: { roomId: v.string(), userId: v.string(), sessionId: v.string(), interval: v.number() },
//   handler: async (ctx, { roomId, userId, sessionId, interval }) => {
//     // TODO: Add your auth checks here.
//     return await presence.heartbeat(ctx, roomId, userId, sessionId, interval);
//   },
// });
//
// export const list = query({
//   args: { roomToken: v.string() },
//   handler: async (ctx, { roomToken }) => {
//     // Avoid adding per-user reads so all subscriptions can share same cache.
//     return await presence.list(ctx, roomToken);
//   },
// });
//
// export const disconnect = mutation({
//   args: { sessionToken: v.string() },
//   handler: async (ctx, { sessionToken }) => {
//     // Can't check auth here because it's called over http from sendBeacon.
//     return await presence.disconnect(ctx, sessionToken);
//   },
// });
export interface PresenceAPI {
  list: FunctionReference<
    "query",
    "public",
    { roomToken: string },
    PresenceState[]
  >;
  heartbeat: Heartbeat;
  disconnect: FunctionReference<"mutation", "public", { sessionToken: string }>;
}

// Presence state for a user within the given room.
export interface PresenceState {
  userId: string;
  online: boolean;
  lastDisconnected: number;
  data?: unknown;
  // Set these accordingly in your Convex app.
  // See ../../example-with-auth/convex/presence.ts for an example.
  name?: string;
  image?: string;
}

// React hook for maintaining presence state.
//
// This hook is designed to be efficient and only sends a message to users
// whenever a member joins or leaves the room, not on every heartbeat.
//
// Use of this hook requires passing in a reference to the Convex presence
// component defined in your Convex app. See ../../example/src/App.tsx for an
// example of how to incorporate this hook into your application.
export default function usePresence(
  presence: PresenceAPI,
  roomId: string,
  userId: string,
  options?: number | PresenceOptions,
  convexUrl?: string,
): PresenceState[] | undefined {
  const convex = useConvex();
  const { interval, baseUrl, heartbeatV2 } = resolvePresenceOptions(
    options,
    convexUrl ?? convex.url,
  );

  const disconnect = useMutation(presence.disconnect);
  const disconnectName = getFunctionName(presence.disconnect);
  const disconnectToken = useCallback(
    (sessionToken: string) => {
      void disconnect({ sessionToken });
    },
    [disconnect],
  );
  const { start, roomToken } = usePresenceSession(
    presence,
    heartbeatV2,
    roomId,
    userId,
    createSessionId,
    disconnectToken,
    baseUrl,
  );
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const { sendHeartbeat, getSessionToken, stop } = start(interval);

    // Send initial heartbeat
    void sendHeartbeat();

    // Clear any existing interval before setting a new one
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
    }
    intervalRef.current = setInterval(sendHeartbeat, interval);

    // Handle page unload.
    const handleUnload = () => {
      const token = getSessionToken();
      if (token) {
        const blob = new Blob(
          [
            JSON.stringify({
              path: disconnectName,
              args: { sessionToken: token },
            }),
          ],
          {
            type: "application/json",
          },
        );
        navigator.sendBeacon(`${baseUrl}/api/mutation`, blob);
      }
    };
    window.addEventListener("beforeunload", handleUnload);

    // Handle visibility changes.
    const handleVisibility = async () => {
      if (document.hidden) {
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        const token = getSessionToken();
        if (token) {
          await disconnect({ sessionToken: token });
        }
      } else {
        void sendHeartbeat();
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
        }
        intervalRef.current = setInterval(sendHeartbeat, interval);
      }
    };
    const wrappedHandleVisibility = () => {
      handleVisibility().catch(console.error);
    };
    document.addEventListener("visibilitychange", wrappedHandleVisibility);

    // Cleanup.
    return () => {
      stop();
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
      document.removeEventListener("visibilitychange", wrappedHandleVisibility);
      window.removeEventListener("beforeunload", handleUnload);
    };
  }, [start, disconnect, disconnectName, baseUrl, interval]);

  const state = useQuery(presence.list, roomToken ? { roomToken } : "skip");
  return useMemo(
    () =>
      state?.slice().sort((a, b) => {
        if (a.userId === userId) return -1;
        if (b.userId === userId) return 1;
        return 0;
      }),
    [state, userId],
  );
}
