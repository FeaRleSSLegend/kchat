import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import type { CallStatus, CallType } from "../types";
import { VideoView } from "./VideoView";

type Props = {
  status: CallStatus;
  callType: CallType;
  peerName: string;
  muted: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  startedAt: number | null;
  onAccept: () => void;
  onDecline: () => void;
  onHangUp: () => void;
  onToggleMute: () => void;
};

function formatElapsed(total: number): string {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

// A voice call has no video element, so the remote stream needs an audio
// element or the other side is heard through nothing at all.
function AudioView({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    element.srcObject = stream;
    if (stream) {
      // Autoplay can be refused before the first user gesture; the accept
      // click counts as one, so this normally succeeds.
      void element.play().catch(() => {
        // If the browser still refuses, the call screen stays usable.
      });
    }
    return () => {
      element.srcObject = null;
    };
  }, [stream]);

  return <audio ref={ref} autoPlay aria-hidden="true" />;
}

export function CallOverlay({
  status,
  callType,
  peerName,
  muted,
  localStream,
  remoteStream,
  startedAt,
  onAccept,
  onDecline,
  onHangUp,
  onToggleMute,
}: Props) {
  // An offer that fails validation answers within milliseconds; keep the
  // screen out of the way so a refused call never flashes up.
  const [visible, setVisible] = useState(status !== "outgoing");

  useEffect(() => {
    if (status !== "outgoing") {
      setVisible(true);
      return;
    }
    setVisible(false);
    const timer = window.setTimeout(() => setVisible(true), 400);
    return () => window.clearTimeout(timer);
  }, [status]);

  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (status !== "active" || startedAt === null) {
      setElapsed(0);
      return;
    }
    const read = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    read();
    const timer = window.setInterval(read, 1000);
    return () => window.clearInterval(timer);
  }, [status, startedAt]);

  if (status === "idle" || !visible) {
    return null;
  }

  const isVideo = callType === "video";

  // A connected call floats in the corner instead of covering the screen,
  // so the conversation behind it stays readable and typeable.
  if (status === "active") {
    return (
      <div
        className={`call-float ${isVideo ? "call-float-video" : "call-float-voice"}`}
        role="dialog"
        aria-label={`${callType} call with ${peerName}`}
      >
        {isVideo ? (
          <div className="call-media">
            {remoteStream ? (
              <VideoView stream={remoteStream} className="call-video-remote" />
            ) : (
              <div className="call-video-placeholder" aria-hidden="true" />
            )}
            {localStream ? (
              <VideoView stream={localStream} className="call-video-local" muted />
            ) : null}
            {!remoteStream ? (
              <span className="call-video-wait">Connecting...</span>
            ) : null}
          </div>
        ) : (
          <AudioView stream={remoteStream} />
        )}

        <div className="call-float-meta">
          <span className="call-float-peer">{peerName}</span>
          <span className="call-float-status">{formatElapsed(elapsed)}</span>
        </div>

        <div className="call-float-actions">
          <button
            type="button"
            className={`call-button ${muted ? "call-button-muted" : ""}`}
            onClick={onToggleMute}
            aria-label={muted ? "Unmute microphone" : "Mute microphone"}
            aria-pressed={muted}
          >
            {muted ? (
              <MicOff size={20} aria-hidden="true" />
            ) : (
              <Mic size={20} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="call-button call-button-hangup"
            onClick={onHangUp}
            aria-label="Hang up"
          >
            <PhoneOff size={20} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  // Ringing (incoming or outgoing) keeps the fullscreen card: there is
  // nothing to do but accept or decline.
  const statusText =
    status === "incoming" ? `Incoming ${callType} call` : "Calling...";

  return (
    <div
      className="call-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${callType} call with ${peerName}`}
    >
      <div className={`call-card ${isVideo ? "call-card-video" : ""}`}>
        {isVideo ? (
          <div className="call-media">
            {remoteStream ? (
              <VideoView stream={remoteStream} className="call-video-remote" />
            ) : (
              <div className="call-video-placeholder" aria-hidden="true" />
            )}
            {localStream ? (
              <VideoView stream={localStream} className="call-video-local" muted />
            ) : null}
          </div>
        ) : (
          <AudioView stream={remoteStream} />
        )}

        <div className="call-meta">
          <span className="call-peer">{peerName}</span>
          <span className="call-status">{statusText}</span>
        </div>

        <div className="call-actions">
          {status === "incoming" ? (
            <>
              <button
                type="button"
                className="call-button call-button-decline"
                onClick={onDecline}
                aria-label="Decline call"
              >
                <PhoneOff size={22} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="call-button call-button-accept"
                onClick={onAccept}
                aria-label="Accept call"
              >
                <Phone size={22} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={`call-button ${muted ? "call-button-muted" : ""}`}
                onClick={onToggleMute}
                aria-label={muted ? "Unmute microphone" : "Mute microphone"}
                aria-pressed={muted}
              >
                {muted ? (
                  <MicOff size={22} aria-hidden="true" />
                ) : (
                  <Mic size={22} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="call-button call-button-hangup"
                onClick={onHangUp}
                aria-label="Hang up"
              >
                <PhoneOff size={22} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
