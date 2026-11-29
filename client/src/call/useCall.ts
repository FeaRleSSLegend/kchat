import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { playCallEnd, playConnect, playRing } from "./sounds";
import type { CallStatus, CallType, SocketEvent } from "../types";

/**
 * WebRTC calls for a 1:1 DM.
 *
 * Media flows peer-to-peer; every signaling frame (offer, answer, ICE
 * candidate, reject, hang-up) rides the existing /ws socket, and the call
 * screen lives only in React state - nothing is written to storage.
 */

type Options = {
  send: (payload: unknown) => boolean;
  token: string | null;
  meId: number | null;
  onlineIds: Set<number>;
  conversationName: (conversationId: number) => string;
};

type CallState = {
  status: CallStatus;
  callType: CallType;
  conversationId: number | null;
  peerId: number | null;
  peerName: string;
  muted: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  startedAt: number | null;
};

const IDLE: CallState = {
  status: "idle",
  callType: "voice",
  conversationId: null,
  peerId: null,
  peerName: "",
  muted: false,
  localStream: null,
  remoteStream: null,
  startedAt: null,
};

function mediaErrorMessage(error: unknown): string | null {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Microphone or camera access was denied. Allow access to start a call.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No microphone or camera was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "Your microphone or camera is already in use by another app.";
    case "NotSupportedError":
      return "This browser cannot start a call here. Use localhost or open the app over HTTPS.";
    default:
      return null;
  }
}

function failureMessage(error: unknown): string {
  return mediaErrorMessage(error) ?? "The call could not be started.";
}

function requestMedia(callType: CallType): Promise<MediaStream> {
  const media = navigator.mediaDevices;
  if (!media || typeof media.getUserMedia !== "function") {
    return Promise.reject(
      new DOMException("getUserMedia is unavailable", "NotSupportedError"),
    );
  }
  const constraints: MediaStreamConstraints =
    callType === "video" ? { audio: true, video: true } : { audio: true, video: false };
  return media.getUserMedia(constraints);
}

export function useCall({
  send,
  token,
  meId,
  onlineIds,
  conversationName,
}: Options) {
  const [state, setState] = useState<CallState>(IDLE);
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState("");

  const stateRef = useRef<CallState>(IDLE);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  // Candidates that arrived before the remote description was set.
  const pendingRef = useRef<RTCIceCandidateInit[]>([]);
  const incomingRef = useRef<{
    conversationId: number;
    callType: CallType;
    sdp: string;
  } | null>(null);
  const iceServersRef = useRef<RTCIceServer[] | null>(null);
  const startingRef = useRef(false);
  // Signaling frames are processed one at a time, in arrival order.
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const patch = useCallback((next: Partial<CallState>) => {
    const merged = { ...stateRef.current, ...next };
    stateRef.current = merged;
    setState(merged);
  }, []);

  const cleanup = useCallback(() => {
    const stream = localStreamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      localStreamRef.current = null;
    }
    const pc = pcRef.current;
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // The connection may already be gone.
      }
      pcRef.current = null;
    }
    pendingRef.current = [];
    incomingRef.current = null;
    startingRef.current = false;
    setStarting(false);
    stateRef.current = IDLE;
    setState(IDLE);
  }, []);

  const finish = useCallback(
    (message?: string) => {
      const idle = stateRef.current.status === "idle" && !startingRef.current;
      if (idle) {
        if (message) {
          setNotice(message);
        }
        return;
      }
      cleanup();
      if (message) {
        setNotice(message);
      }
    },
    [cleanup],
  );

  const loadIceServers = useCallback(async (): Promise<RTCIceServer[]> => {
    if (iceServersRef.current) {
      return iceServersRef.current;
    }
    if (!token) {
      return [];
    }
    try {
      const config = await api.ice(token);
      const servers = Array.isArray(config?.iceServers) ? config.iceServers : [];
      iceServersRef.current = servers;
      return servers;
    } catch {
      // Calls between tabs on one machine work with host candidates alone.
      return [];
    }
  }, [token]);

  const flushPending = useCallback(async (pc: RTCPeerConnection) => {
    const queued = pendingRef.current;
    pendingRef.current = [];
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // A stray candidate is not worth failing the call for.
      }
    }
  }, []);

  const createPeerConnection = useCallback(
    (iceServers: RTCIceServer[]) => {
      const pc = new RTCPeerConnection({ iceServers });

      pc.onicecandidate = (event) => {
        if (!event.candidate) {
          return;
        }
        const peerId = stateRef.current.peerId;
        if (peerId === null) {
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
        send({ type: "ice_candidate", toUserId: peerId, candidate });
      };

      pc.ontrack = (event) => {
        let stream = event.streams[0];
        if (!stream) {
          stream = stateRef.current.remoteStream ?? new MediaStream();
          if (!stream.getTracks().includes(event.track)) {
            stream.addTrack(event.track);
          }
        }
        patch({ remoteStream: stream });
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") {
          finish("The call failed.");
        }
      };

      return pc;
    },
    [send, patch, finish],
  );

  const startCall = useCallback(
    async (
      conversationId: number,
      peerId: number,
      peerName: string,
      callType: CallType,
    ) => {
      if (!token || meId === null) {
        return;
      }
      if (stateRef.current.status !== "idle" || startingRef.current) {
        return;
      }
      startingRef.current = true;
      setStarting(true);
      setNotice("");
      try {
        const stream = await requestMedia(callType);
        localStreamRef.current = stream;

        const iceServers = await loadIceServers();
        patch({
          status: "outgoing",
          callType,
          conversationId,
          peerId,
          peerName,
          localStream: stream,
          remoteStream: null,
          startedAt: null,
          muted: false,
        });

        const pc = createPeerConnection(iceServers);
        pcRef.current = pc;
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const sent = send({
          type: "call_offer",
          conversationId,
          toUserId: peerId,
          callType,
          sdp: pc.localDescription?.sdp ?? offer.sdp,
        });
        if (!sent) {
          finish("Your connection is not ready. Try the call again in a moment.");
        }
      } catch (error) {
        finish(failureMessage(error));
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [token, meId, loadIceServers, patch, createPeerConnection, send, finish],
  );

  const acceptCall = useCallback(async () => {
    const current = stateRef.current;
    if (current.status !== "incoming") {
      return;
    }
    const incoming = incomingRef.current;
    const peerId = current.peerId;
    if (!incoming || peerId === null) {
      finish();
      return;
    }

    startingRef.current = true;
    setStarting(true);
    setNotice("");
    try {
      const stream = await requestMedia(incoming.callType);
      localStreamRef.current = stream;

      const iceServers = await loadIceServers();
      patch({
        localStream: stream,
        remoteStream: null,
        muted: false,
      });

      const pc = createPeerConnection(iceServers);
      pcRef.current = pc;
      for (const track of stream.getTracks()) {
        pc.addTrack(track, stream);
      }

      await pc.setRemoteDescription({ type: "offer", sdp: incoming.sdp });
      await flushPending(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const sent = send({
        type: "call_answer",
        toUserId: peerId,
        sdp: pc.localDescription?.sdp ?? answer.sdp,
      });
      if (!sent) {
        throw new Error("The connection dropped before the call could be answered.");
      }
      patch({ status: "active", startedAt: Date.now() });
    } catch (error) {
      // Never leave the caller ringing: say no and drop everything.
      if (peerId !== null) {
        send({ type: "call_reject", toUserId: peerId });
      }
      finish(failureMessage(error));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [loadIceServers, patch, createPeerConnection, flushPending, send, finish]);

  const declineCall = useCallback(() => {
    const peerId = stateRef.current.peerId;
    if (stateRef.current.status !== "incoming") {
      return;
    }
    if (peerId !== null) {
      send({ type: "call_reject", toUserId: peerId });
    }
    finish();
  }, [send, finish]);

  const hangUp = useCallback(() => {
    const current = stateRef.current;
    if (current.status === "idle") {
      return;
    }
    if (current.peerId !== null) {
      send({ type: "call_end", toUserId: current.peerId });
    }
    finish();
  }, [send, finish]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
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
        case "call_offer": {
          if (event.fromUserId === meId) {
            return;
          }
          if (current.status !== "idle" || startingRef.current) {
            return;
          }
          incomingRef.current = {
            conversationId: event.conversationId,
            callType: event.callType,
            sdp: event.sdp,
          };
          patch({
            status: "incoming",
            callType: event.callType,
            conversationId: event.conversationId,
            peerId: event.fromUserId,
            peerName: conversationName(event.conversationId) || `User ${event.fromUserId}`,
            localStream: null,
            remoteStream: null,
            startedAt: null,
            muted: false,
          });
          return;
        }

        case "call_answer": {
          if (event.fromUserId !== current.peerId || current.status !== "outgoing") {
            return;
          }
          const pc = pcRef.current;
          if (!pc) {
            return;
          }
          try {
            await pc.setRemoteDescription({ type: "answer", sdp: event.sdp });
            await flushPending(pc);
            patch({ status: "active", startedAt: Date.now() });
          } catch {
            finish("The call could not be connected.");
          }
          return;
        }

        case "ice_candidate": {
          if (event.fromUserId !== current.peerId) {
            return;
          }
          const pc = pcRef.current;
          if (!pc || !pc.remoteDescription) {
            pendingRef.current.push(event.candidate);
            return;
          }
          try {
            await pc.addIceCandidate(event.candidate);
          } catch {
            // Stray candidates are ignored, the call keeps going.
          }
          return;
        }

        case "call_reject": {
          if (event.fromUserId !== current.peerId || current.status !== "outgoing") {
            return;
          }
          finish("Call declined.");
          return;
        }

        case "call_end": {
          if (event.fromUserId !== current.peerId || current.status === "idle") {
            return;
          }
          finish("Call ended.");
          return;
        }

        case "call_error": {
          finish(event.message);
          return;
        }

        case "error": {
          // A call signal the server refused while we were dialing.
          if (stateRef.current.status === "outgoing") {
            finish(event.message);
          }
          return;
        }

        default:
          return;
      }
    },
    [meId, conversationName, patch, flushPending, finish],
  );

  const handleEvent = useCallback(
    (event: SocketEvent) => {
      queueRef.current = queueRef.current
        .then(() => processEvent(event))
        .catch(() => {
          // One bad frame must not break the queue or the screen.
        });
    },
    [processEvent],
  );

  // Ring while the call is coming or going, chime when it connects, and
  // give a short falling tone when it ends. Every loop stops itself the
  // moment the status changes, so nothing rings after the screen is gone.
  const previousStatusRef = useRef<CallStatus>("idle");
  useEffect(() => {
    const previous = previousStatusRef.current;
    previousStatusRef.current = state.status;

    if (state.status === "outgoing") {
      return playRing("outgoing");
    }
    if (state.status === "incoming") {
      return playRing("incoming");
    }
    if (state.status === "active" && previous !== "active") {
      playConnect();
    }
    if (state.status === "idle" && previous !== "idle") {
      playCallEnd();
    }
    return undefined;
  }, [state.status]);

  // The other side went offline: end the call here instead of hanging forever.
  useEffect(() => {
    const current = stateRef.current;
    if (current.status !== "active" && current.status !== "incoming") {
      return;
    }
    if (current.peerId === null || onlineIds.has(current.peerId)) {
      return;
    }
    finish("Call ended.");
  }, [state.status, state.peerId, onlineIds, finish]);

  // Logging out mid-call must not leave a call screen behind.
  useEffect(() => {
    if (!token) {
      finish();
    }
  }, [token, finish]);

  // Stop media and close the peer connection if the app unmounts.
  useEffect(() => cleanup, [cleanup]);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => setNotice(""), 8000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return {
    status: state.status,
    callType: state.callType,
    peerName: state.peerName,
    muted: state.muted,
    localStream: state.localStream,
    remoteStream: state.remoteStream,
    startedAt: state.startedAt,
    starting,
    notice,
    busy: state.status !== "idle" || starting,
    startCall,
    acceptCall,
    declineCall,
    hangUp,
    toggleMute,
    handleEvent,
  };
}
