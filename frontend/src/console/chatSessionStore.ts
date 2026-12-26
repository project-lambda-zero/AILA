import { create } from "zustand";

/** The operation actions themselves come from durable session responses. Only
 * the active session identity is shared; acted-message state would go stale
 * across reloads and must never stand in for server confirmation state. */
interface ChatSessionState {
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
}

export const useChatSession = create<ChatSessionState>((set) => ({
  sessionId: null,
  setSessionId: (id) => set({ sessionId: id }),
}));
