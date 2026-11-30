import { useCallback, useEffect, useRef, useState } from "react";
import { loadIceServers } from "./ice";
import { failureMessage, requestMedia } from "./media";
import type { SocketEvent } from "../types";
import type { SocketStatus } from "../useSocket";

/**
 * WebRTC mesh for group call rooms.
 *
 * One RTCPeerConnection per other participant, capped by the server at 8.
 * Signaling (room_join, room_leave, room_offer, room_answer, room_ice) rides
 * the same /ws socket as chat; room_state says who is in the room. Nobody is
 * ever rung: members see the room in the group chat and join when they want.
 */

type Options = {
  send: (payload: unknown) => boolean;
  token: string | null;
  meId: number | null;
  socketStatus: SocketStatus;
};

export type RoomRemote = {
  userId: number;
  stream: MediaStream | null;
};

type RoomState = {
  conversationId: number | null;
  localStream: MediaStream | null;
  remotes: RoomRemote[];
  muted: boolean;
};

const EMPTY: RoomState = {
  conversationId: null,
  localStream: null,
  remotes: [],
  muted: false,
};

type Peer = {
  pc: RTCPeerConnection;
  // Candidates that arrived before the remote description was set.
  pendingIce: RTCIceCandidateInit[];
};

async function flushPeerIce(peer: Peer): Promise<void> {
  const queued = peer.pendingIce;
  peer.pendingIce = [];
  for (const candidate of queued) {
    try {
      await peer.pc.addIceCandidate(candidate);
    } catch {
      // A stray candidate is not worth failing the room for.
    }
  }
}

export function useRoomCall({ send, token, meId, socketStatus }: Options) {
  const [state, setState] = useState<RoomState>(EMPTY);
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState("");

  const stateRef = useRef<RoomState>(EMPTY);
  const peersRef = useRef(new Map<number, Peer>());
  const iceServersRef = useRef<RTCIceServer[]>([]);
  // True once the server confirmed our place in the room.
  const confirmedRef = useRef(false);
  const startingRef = useRef(false);
  // Signaling frames are processed one at a time, in arrival order.
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const patch = useCallback((next: Partial<RoomState>) => {
    const merged = { ...stateRef.current, ...next };
    stateRef.current = merged;
    setState(merged);
  }, []);

  const closePeer = useCallback(
    (userId: number) => {
      const peer = peersRef.current.get(userId);
      if (!peer) {
        return;
      }
      peersRef.current.delete(userId);
      peer.pc.onicecandidate = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      try {
        peer.pc.close();
      } catch {
        // The connection may already be gone.
      }
      patch({
        remotes: stateRef.current.remotes.filter((entry) => entry.userId !== userId),
      });
    },
    [patch],
  );

  // Stop media and close every peer WITHOUT sending anything: used on a
  // normal leave (after room_leave) and when the socket has dropped and the
  // server has already removed us from the room.
  const cleanupLocal = useCallback(() => {
    const stream = stateRef.current.localStream;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
    for (const userId of [...peersRef.current.keys()]) {
      closePeer(userId);
    }
    confirmedRef.current = false;
    startingRef.current = false;
    setStarting(false);
    patch({ ...EMPTY, remotes: [] });
  }, [closePeer, patch]);

  const ensurePeer = useCallback(
    (userId: number): Peer => {
      const existing = peersRef.current.get(userId);
      if (existing) {
        return existing;
      }

      const conversationId = stateRef.current.conversationId;
      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      const peer: Peer = { pc, pendingIce: [] };
      peersRef.current.set(userId, peer);

      pc.onicecandidate = (event) => {
        if (!event.candidate || conversationId === null) {
          return;
        }
        const candidate: RTCIceCandidateInit =
          typeof event.candidate.toJSON === "function"
            ? event.candidate.toJSON()
            : {
                candidate: event.candidate.candidate,
                sdpMid: event.candidate.sdpMid,
                sdpMLineIndex: event.candidate.sdpMLineIndex,
              };
        send({ type: "room_ice", conversationId, toUserId: userId, candidate });
      };

      pc.ontrack = (event) => {
        let stream = event.streams[0];
        if (!stream) {
          const current =
            stateRef.current.remotes.find((entry) => entry.userId === userId)?.stream ??
            null;
          stream = current ?? new MediaStream();
          if (!stream.getTracks().includes(event.track)) {
            stream.addTrack(event.track);
          }
        }
        const remotes = stateRef.current.remotes;
        const index = remotes.findIndex((entry) => entry.userId === userId);
        if (index < 0) {
          patch({ remotes: [...remotes, { userId, stream }] });
        } else if (remotes[index].stream !== stream) {
          const next = [...remotes];
          next[index] = { userId, stream };
          patch({ remotes: next });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") {
          closePeer(userId);
        }
      };

      const local = stateRef.current.localStream;
      if (local) {
        for (const track of local.getTracks()) {
          pc.addTrack(track, local);
        }
      }

      return peer;
    },
    [send, patch, closePeer],
  );

  const sendOffer = useCallback(
    async (userId: number) => {
      const conversationId = stateRef.current.conversationId;
      if (conversationId === null) {
        return;
      }
      const peer = ensurePeer(userId);
      try {
        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        const sent = send({
          type: "room_offer",
          conversationId,
          toUserId: userId,
          sdp: peer.pc.localDescription?.sdp ?? offer.sdp,
        });
        if (!sent) {
          throw new Error("signaling unavailable");
        }
      } catch {
        closePeer(userId);
      }
    },
    [ensurePeer, send, closePeer],
  );

  const enqueue = useCallback((task: () => Promise<void>) => {
    queueRef.current = queueRef.current.then(task).catch(() => {
      // One bad frame must not break the queue or the room.
    });
  }, []);

  const join = useCallback(
    async (conversationId: number) => {
      if (!token || meId === null || startingRef.current) {
        return;
      }
      if (stateRef.current.conversationId === conversationId) {
        return;
      }

      // Only one room at a time: leave the previous one first.
      if (stateRef.current.conversationId !== null) {
        send({ type: "room_leave", conversationId: stateRef.current.conversationId });
        cleanupLocal();
      }

      startingRef.current = true;
      setStarting(true);
      setNotice("");
      try {
        let stream: MediaStream;
        try {
          stream = await requestMedia("video");
        } catch (error) {
          const name = error instanceof DOMException ? error.name : "";
          if (
            name === "NotAllowedError" ||
            name === "PermissionDeniedError" ||
            name === "SecurityError"
          ) {
            // Denied permission is reported, never silently worked around.
            throw error;
          }
          // No camera (or it is busy): a microphone-only room still works.
          stream = await requestMedia("voice");
        }
        iceServersRef.current = await loadIceServers(token);
        patch({
          conversationId,
          localStream: stream,
          remotes: [],
          muted: false,
        });
        if (!send({ type: "room_join", conversationId })) {
          throw new Error("Your connection is not ready. Try again in a moment.");
        }
      } catch (error) {
        cleanupLocal();
        setNotice(failureMessage(error));
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [token, meId, send, patch, cleanupLocal],
  );

  const leave = useCallback(() => {
    const conversationId = stateRef.current.conversationId;
    if (conversationId === null) {
      return;
    }
    send({ type: "room_leave", conversationId });
    cleanupLocal();
  }, [send, cleanupLocal]);

  const toggleMute = useCallback(() => {
    const stream = stateRef.current.localStream;
    if (!stream) {
      return;
    }
    const muted = !stateRef.current.muted;
    for (const track of stream.getAudioTracks()) {
      track.enabled = !muted;
    }
    patch({ muted });
  }, [patch]);

  const processEvent = useCallback(
    async (event: SocketEvent) => {
      const current = stateRef.current;

      switch (event.type) {
        case "room_state": {
          if (event.conversationId !== current.conversationId) {
            // Room state for other groups is the chat header's business.
            return;
          }
          const userIds = event.participants.map((entry) => entry.userId);
          if (meId === null || !userIds.includes(meId)) {
            // The server no longer has us in this room.
            cleanupLocal();
            return;
          }
          confirmedRef.current = true;

          for (const userId of [...peersRef.current.keys()]) {
            if (!userIds.includes(userId)) {
              closePeer(userId);
            }
          }

          // Connect to everyone we do not have yet. Both sides may offer at
          // once when two people join together; the lower user id wins, so
          // exactly one offer survives.
          for (const userId of userIds) {
            if (userId !== meId && !peersRef.current.has(userId)) {
              enqueue(() => sendOffer(userId));
            }
          }
          return;
        }

        case "room_offer": {
          if (event.conversationId !== current.conversationId || event.fromUserId === meId) {
            return;
          }
          const existing = peersRef.current.get(event.fromUserId);
          if (existing && existing.pc.signalingState === "have-local-offer") {
            // Our offer crossed theirs: keep ours unless theirs is from the
            // lower id.
            if (meId !== null && meId > event.fromUserId) {
              closePeer(event.fromUserId);
            } else {
              return;
            }
          }
          const peer = ensurePeer(event.fromUserId);
          try {
            await peer.pc.setRemoteDescription({ type: "offer", sdp: event.sdp });
            await flushPeerIce(peer);
            const answer = await peer.pc.createAnswer();
            await peer.pc.setLocalDescription(answer);
            const sent = send({
              type: "room_answer",
              conversationId: event.conversationId,
              toUserId: event.fromUserId,
              sdp: peer.pc.localDescription?.sdp ?? answer.sdp,
            });
            if (!sent) {
              closePeer(event.fromUserId);
            }
          } catch {
            closePeer(event.fromUserId);
          }
          return;
        }

        case "room_answer": {
          if (event.conversationId !== current.conversationId) {
            return;
          }
          const peer = peersRef.current.get(event.fromUserId);
          if (!peer) {
            return;
          }
          try {
            await peer.pc.setRemoteDescription({ type: "answer", sdp: event.sdp });
            await flushPeerIce(peer);
          } catch {
            closePeer(event.fromUserId);
          }
          return;
        }

        case "room_ice": {
          if (event.conversationId !== current.conversationId) {
            return;
          }
          const peer = peersRef.current.get(event.fromUserId);
          if (!peer) {
            return;
          }
          if (!peer.pc.remoteDescription) {
            peer.pendingIce.push(event.candidate);
            return;
          }
          try {
            await peer.pc.addIceCandidate(event.candidate);
          } catch {
            // Stray candidates are ignored, the room keeps going.
          }
          return;
        }

        case "error": {
          // A room message the server refused before room_state came back.
          if (stateRef.current.conversationId !== null && !confirmedRef.current) {
            cleanupLocal();
            setNotice(event.message);
          }
          return;
        }

        default:
          return;
      }
    },
    [meId, cleanupLocal, closePeer, ensurePeer, enqueue, sendOffer, send],
  );

  const handleEvent = useCallback(
    (event: SocketEvent) => {
      enqueue(() => processEvent(event));
    },
    [enqueue, processEvent],
  );

  // The server removes us from every room when our socket drops, so a dead
  // connection means: stop media, show nothing, join again later by hand.
  useEffect(() => {
    if (socketStatus === "open") {
      return;
    }
    if (stateRef.current.conversationId !== null || stateRef.current.localStream) {
      cleanupLocal();
    }
  }, [socketStatus, cleanupLocal]);

  // Stop media and close every peer connection if the app unmounts.
  useEffect(() => cleanupLocal, [cleanupLocal]);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => setNotice(""), 8000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return {
    conversationId: state.conversationId,
    localStream: state.localStream,
    remotes: state.remotes,
    muted: state.muted,
    starting,
    notice,
    busy: state.conversationId !== null || starting,
    join,
    leave,
    toggleMute,
    handleEvent,
  };
}
