import { useQuery, useConvex } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";

import {
  resolvePresenceOptions,
  type Heartbeat,
  type PresenceOptions,
} from "../react/useHeartbeatTransport.js";
export type { PresenceOptions } from "../react/useHeartbeatTransport.js";
import { usePresenceSession } from "../react/usePresenceSession.js";

export type PresenceAPI = {
  list: FunctionReference<
    "query",
    "public",
    { roomToken: string },
    PresenceState[]
  >;
  heartbeat: Heartbeat;
  disconnect: FunctionReference<"mutation", "public", { sessionToken: string }>;
};

// Presence state for a user within the given room.
export type PresenceState = {
  userId: string;
  online: boolean;
  lastDisconnected: number;
};

export function usePresence(
  presence: PresenceAPI,
  roomId: string,
  userId: string,
  options?: number | PresenceOptions,
  convexUrl?: string,
) {
  const convex = useConvex();
  const { interval, baseUrl, heartbeatV2 } = resolvePresenceOptions(
    options,
    convexUrl ?? convex.url,
  );

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const disconnectName = getFunctionName(presence.disconnect);

  const fireAndForgetDisconnect = useCallback(
    (token: string) => {
      fetch(`${baseUrl}/api/mutation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: disconnectName,
          args: { sessionToken: token },
        }),
      }).catch(() => {});
    },
    [baseUrl, disconnectName],
  );

  const { start, roomToken } = usePresenceSession(
    presence,
    heartbeatV2,
    roomId,
    userId,
    Crypto.randomUUID,
    fireAndForgetDisconnect,
    baseUrl,
  );
  useEffect(() => {
    const { sendHeartbeat, getSessionToken, stop } = start(interval);

    // initial heartbeat + interval
    void sendHeartbeat();
    intervalRef.current = setInterval(sendHeartbeat, interval);

    // handle app state changes instead of beforeunload/visibility
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        if (intervalRef.current) clearInterval(intervalRef.current);
        const token = getSessionToken();
        if (token) fireAndForgetDisconnect(token);
      } else if (state === "active") {
        void sendHeartbeat();
        // iOS can go inactive -> active without entering the background.
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
        }
        intervalRef.current = setInterval(sendHeartbeat, interval);
      }
    });

    return () => {
      stop();

      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }

      subscription.remove();
    };
  }, [start, interval, fireAndForgetDisconnect]);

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
