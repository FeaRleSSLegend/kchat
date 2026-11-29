import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import type { CallStatus, CallType } from "../types";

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

function VideoView({
  stream,
  className,
  muted = false,
}: {
  stream: MediaStream | null;
  className: string;
  muted?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    element.srcObject = stream;
    return () => {
      element.srcObject = null;
    };
  }, [stream]);

  return (
    <video
      ref={ref}
      className={className}
      autoPlay
      playsInline
      muted={muted}
      aria-hidden="true"
    />
  );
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
  const statusText =
    status === "incoming"
      ? `Incoming ${callType} call`
      : status === "outgoing"
        ? "Calling..."
        : formatElapsed(elapsed);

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
            {status === "active" && !remoteStream ? (
              <span className="call-video-wait">Connecting...</span>
            ) : null}
          </div>
        ) : null}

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
