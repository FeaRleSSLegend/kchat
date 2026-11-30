import { Mic, MicOff, PhoneOff } from "lucide-react";
import { VideoView } from "./VideoView";
import type { RoomRemote } from "./useRoomCall";

type Props = {
  localStream: MediaStream | null;
  remotes: RoomRemote[];
  usernames: Record<number, string>;
  muted: boolean;
  onToggleMute: () => void;
  onLeave: () => void;
};

type Tile = {
  key: string;
  stream: MediaStream | null;
  label: string;
  local: boolean;
};

/**
 * The group call window. It floats over the chat so messages can still be
 * read and sent while the call is running. Every remote stream gets a video
 * element on top of the placeholder: audio-only peers show the placeholder
 * while their sound plays through the same element.
 */
export function RoomPanel({
  localStream,
  remotes,
  usernames,
  muted,
  onToggleMute,
  onLeave,
}: Props) {
  const tiles: Tile[] = [
    { key: "local", stream: localStream, label: "You", local: true },
    ...remotes.map((entry) => ({
      key: `peer-${entry.userId}`,
      stream: entry.stream,
      label: usernames[entry.userId] ?? `User ${entry.userId}`,
      local: false,
    })),
  ];

  return (
    <div
      className="call-float call-float-video room-panel"
      role="dialog"
      aria-label="Group call"
    >
      <div className="room-grid">
        {tiles.map((tile) => (
          <div className="room-tile" key={tile.key}>
            <div className="room-tile-media">
              <div className="call-video-placeholder" aria-hidden="true" />
              <VideoView
                stream={tile.stream}
                className={tile.local ? "room-video room-video-local" : "room-video"}
                muted={tile.local}
              />
            </div>
            <span className="room-tile-name">{tile.label}</span>
          </div>
        ))}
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
          onClick={onLeave}
          aria-label="Leave call"
        >
          <PhoneOff size={20} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
