import { useEffect, useRef, useState } from "react";
import { Maximize2, MessageSquare, Mic, MicOff, PhoneOff, Video, VideoOff } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { useTileLayout } from "./useTileLayout";
import { VideoView } from "./VideoView";

export type Participant = {
  key: string;
  // Used for the avatar and colour; label is what is written on the tile.
  name: string;
  label: string;
  stream: MediaStream | null;
  camera: boolean;
  muted: boolean;
  local: boolean;
};

type Props = {
  title: string;
  status: string;
  participants: Participant[];
  muted: boolean;
  camera: boolean;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onLeave: () => void;
};

const GRADIENTS = [
  "linear-gradient(140deg, #2563eb, #1e1b4b)",
  "linear-gradient(140deg, #db2777, #3b0764)",
  "linear-gradient(140deg, #0d9488, #082f49)",
  "linear-gradient(140deg, #ea580c, #450a0a)",
  "linear-gradient(140deg, #7c3aed, #172554)",
  "linear-gradient(140deg, #16a34a, #042f2e)",
];

function gradientFor(name: string): string {
  let sum = 0;
  for (const char of name) {
    sum += char.codePointAt(0) ?? 0;
  }
  return GRADIENTS[sum % GRADIENTS.length];
}

// Sound lives outside the tiles so it keeps playing while minimized.
function RemoteAudio({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    element.srcObject = stream;
    if (stream) {
      void element.play().catch(() => {
        // The join or accept click normally satisfies autoplay rules.
      });
    }
    return () => {
      element.srcObject = null;
    };
  }, [stream]);

  return <audio ref={ref} autoPlay aria-hidden="true" />;
}

/**
 * The call room: its own full screen, one tile per person, camera optional.
 * It can be minimized to a small bar to read and write messages.
 */
export function CallRoom({
  title,
  status,
  participants,
  muted,
  camera,
  onToggleMute,
  onToggleCamera,
  onLeave,
}: Props) {
  const [minimized, setMinimized] = useState(false);
  const layout = useTileLayout(participants.length);

  const controls = (
    <div className="stage-controls">
      <button
        type="button"
        className={`call-button ${muted ? "call-button-muted" : ""}`}
        onClick={onToggleMute}
        aria-label={muted ? "Unmute microphone" : "Mute microphone"}
        aria-pressed={muted}
      >
        {muted ? <MicOff size={20} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
      </button>
      <button
        type="button"
        className={`call-button ${camera ? "call-button-on" : ""}`}
        onClick={onToggleCamera}
        aria-label={camera ? "Turn camera off" : "Turn camera on"}
        aria-pressed={camera}
      >
        {camera ? <Video size={20} aria-hidden="true" /> : <VideoOff size={20} aria-hidden="true" />}
      </button>
      <button
        type="button"
        className="call-button call-button-hangup"
        onClick={onLeave}
        aria-label="Leave call"
      >
        <PhoneOff size={20} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <>
      {participants
        .filter((person) => !person.local)
        .map((person) => (
          <RemoteAudio key={person.key} stream={person.stream} />
        ))}

      {minimized ? (
        <div className="stage-mini" role="dialog" aria-label={`Call: ${title}`}>
          <button type="button" className="stage-mini-open" onClick={() => setMinimized(false)}>
            <span className="stage-mini-title">{title}</span>
            <span className="stage-mini-status">
              <Maximize2 size={12} aria-hidden="true" /> {status}
            </span>
          </button>
          {controls}
        </div>
      ) : (
        <div className="stage" role="dialog" aria-label={`Call: ${title}`}>
          <header className="stage-header">
            <div className="stage-heading">
              <h2>{title}</h2>
              <p>{status}</p>
            </div>
            <button type="button" className="stage-minimize" onClick={() => setMinimized(true)}>
              <MessageSquare size={16} aria-hidden="true" />
              Back to chat
            </button>
          </header>
          <div className="stage-grid" ref={layout.ref} style={layout.gridStyle}>
            {participants.map((person, index) => (
              <div
                className="stage-tile"
                key={person.key}
                style={{ ...layout.tileStyle(index), background: gradientFor(person.name) }}
              >
                {person.camera && person.stream ? (
                  <VideoView
                    stream={person.stream}
                    className={person.local ? "stage-video stage-video-local" : "stage-video"}
                    muted
                  />
                ) : (
                  <div className="stage-identity">
                    <Avatar name={person.name} size={layout.avatarSize} />
                  </div>
                )}
                <span className="stage-name">
                  {person.muted ? <MicOff size={13} aria-label="Muted" /> : null}
                  {person.label}
                </span>
              </div>
            ))}
          </div>
          {controls}
        </div>
      )}
    </>
  );
}
