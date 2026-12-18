export type HeartbeatArgs = {
  roomId: string;
  userId: string;
  sessionId: string;
  interval: number;
};
export type Tokens = { roomToken: string; sessionToken: string };
export type Handshake = Tokens & { handle: string };

// Keep the last full handshake for this mutation and its matching session.
export function resumeProtocol(
  mutate: (
    args: HeartbeatArgs & { handle?: string },
  ) => Promise<Handshake | null>,
) {
  let saved:
    | (Handshake & Pick<HeartbeatArgs, "roomId" | "userId" | "sessionId">)
    | undefined;
  return async (args: HeartbeatArgs) => {
    const prior =
      saved?.sessionId === args.sessionId &&
      saved.roomId === args.roomId &&
      saved.userId === args.userId
        ? saved
        : undefined;
    const reply = await mutate(
      prior ? { ...args, handle: prior.handle } : args,
    );
    if (reply)
      saved = {
        ...reply,
        sessionId: args.sessionId,
        roomId: args.roomId,
        userId: args.userId,
      };
    const confirmed = reply ?? prior;
    if (!confirmed) throw new Error("A full presence handshake was required");
    return {
      roomToken: confirmed.roomToken,
      sessionToken: confirmed.sessionToken,
    };
  };
}
