import { useMemo } from "react";
import { useMutation, type ReactMutation } from "convex/react";
import type { FunctionReference } from "convex/server";
import {
  resumeProtocol,
  type HeartbeatArgs,
  type Tokens,
  type Handshake,
} from "./resumeProtocol.js";
import useSingleFlight from "./useSingleFlight.js";

export type Heartbeat = FunctionReference<
  "mutation",
  "public",
  HeartbeatArgs,
  Tokens
>;
export type HeartbeatV2 = FunctionReference<
  "mutation",
  "public",
  HeartbeatArgs & { handle?: string },
  Handshake | null
>;

export type PresenceOptions = {
  interval?: number;
  convexUrl?: string;
  /** Application mutation that authorizes each resumable heartbeat. */
  heartbeatV2?: HeartbeatV2;
};

export function resolvePresenceOptions(
  options: number | PresenceOptions | undefined,
  fallbackUrl: string,
) {
  if (typeof options === "number") {
    return { interval: options, baseUrl: fallbackUrl, heartbeatV2: undefined };
  }
  return {
    interval: options?.interval ?? 10000,
    baseUrl: options?.convexUrl ?? fallbackUrl,
    heartbeatV2: options?.heartbeatV2,
  };
}

export function useHeartbeatTransport(
  legacy: Heartbeat,
  upgraded?: HeartbeatV2,
) {
  // Convex binds this function to the current provider and the endpoint's name.
  const mutate = useMutation(upgraded ?? legacy);
  const canResume = upgraded !== undefined;
  const send = useMemo(() => {
    if (!canResume) return mutate as ReactMutation<Heartbeat>;
    const resume = resumeProtocol(mutate as ReactMutation<HeartbeatV2>);
    return async (args: HeartbeatArgs) => {
      try {
        return await resume(args);
      } catch (error) {
        // Periodic renewals have no caller to receive a rejected promise.
        // Retry on the next scheduled heartbeat through the same app endpoint.
        console.error("Presence heartbeat failed", error);
        return undefined;
      }
    };
  }, [canResume, mutate]);
  return useSingleFlight(send);
}
