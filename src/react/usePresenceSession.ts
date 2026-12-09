import { useCallback, useMemo, useRef, useState } from "react";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  useHeartbeatTransport,
  type Heartbeat,
  type HeartbeatV2,
} from "./useHeartbeatTransport.js";

export function usePresenceSession(
  api: { heartbeat: Heartbeat; list: FunctionReference<"query", "public"> },
  upgraded: HeartbeatV2 | undefined,
  roomId: string,
  userId: string,
  createId: () => string,
  disconnect: (sessionToken: string) => void,
  baseUrl: string,
) {
  const heartbeat = useHeartbeatTransport(api.heartbeat, upgraded);
  const listName = getFunctionName(api.list);
  // The same room/user on a different client or endpoint owns a new server
  // session. Cleanup for the old route can then safely finish after the switch.
  const session = useMemo(
    () => ({
      id: createId(),
      heartbeat,
      disconnect,
      roomId,
      userId,
      baseUrl,
      listName,
    }),
    [createId, heartbeat, disconnect, roomId, userId, baseUrl, listName],
  );
  const [subscription, setSubscription] = useState<{
    id: string;
    roomToken: string;
  }>();
  const issued = useRef<{ id: string; sessionToken: string } | null>(null);
  const active = useRef<string | null>(null);

  const start = useCallback(
    (interval: number) => {
      let canceled = false;
      active.current = session.id;
      const getSessionToken = () =>
        issued.current?.id === session.id
          ? issued.current.sessionToken
          : undefined;
      const disconnectIfOrphaned = (token: string) => {
        queueMicrotask(() => {
          if (active.current !== session.id) session.disconnect(token);
        });
      };
      return {
        getSessionToken,
        async sendHeartbeat() {
          const result = await session.heartbeat({
            roomId: session.roomId,
            userId: session.userId,
            sessionId: session.id,
            interval,
          });
          if (!result) return;
          if (canceled) {
            disconnectIfOrphaned(result.sessionToken);
            return;
          }
          issued.current = {
            id: session.id,
            sessionToken: result.sessionToken,
          };
          setSubscription((previous) =>
            previous?.id === session.id &&
            previous.roomToken === result.roomToken
              ? previous
              : { id: session.id, roomToken: result.roomToken },
          );
        },
        stop() {
          canceled = true;
          active.current = null;
          const token = getSessionToken();
          if (token) disconnectIfOrphaned(token);
        },
      };
    },
    [session],
  );

  return {
    start,
    roomToken:
      subscription?.id === session.id ? subscription.roomToken : undefined,
  };
}
