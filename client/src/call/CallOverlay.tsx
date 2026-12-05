import { useEffect, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import type { CallStatus, CallType } from "../types";
import { Avatar } from "../components/Avatar";
import { CallRoom } from "./CallRoom";
import type { MediaState } from "./peerMedia";
import { VideoView } from "./VideoView";

type Props = {
  status: CallStatus;
  callType: CallType;
  peerName: string;
  meName: string;
  muted: boolean;
  camera: boolean;
  remoteMedia: MediaState;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  startedAt: number | null;
  onAccept: () => void;
  onDecline: () => void;
  onHangUp: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
};

function formatElapsed(total: number): string {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function CallOverlay({
  status,
  callType,
  peerName,
  meName,
  muted,
  camera,
  remoteMedia,
  localStream,
  remoteStream,
  startedAt,
  onAccept,
  onDecline,
  onHangUp,
  onToggleMute,
  onToggleCamera,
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

  // A connected call opens the same call room group calls use.
  if (status === "active") {
    return (
      <CallRoom
        title={peerName}
        status={formatElapsed(elapsed)}
        participants={[
          {
            key: "local",
            name: meName,
            label: "You",
            stream: localStream,
            camera,
            muted,
            local: true,
          },
          {
            key: "peer",
            name: peerName,
            label: peerName,
            stream: remoteStream,
            camera: remoteMedia.camera,
            muted: remoteMedia.muted,
            local: false,
          },
        ]}
        muted={muted}
        camera={camera}
        onToggleMute={onToggleMute}
        onToggleCamera={onToggleCamera}
        onLeave={onHangUp}
      />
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
        {isVideo && localStream ? (
          <div className="call-media">
            <VideoView stream={localStream} className="call-video-remote" muted />
          </div>
        ) : (
          <div className="call-identity">
            <Avatar name={peerName} size={88} />
          </div>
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
