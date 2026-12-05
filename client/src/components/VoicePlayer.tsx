import { useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { formatClock } from "../format";

/**
 * Voice note player. The length comes from the recorder, because browser
 * recordings often carry no duration in the file itself.
 */
export function VoicePlayer({ src, duration }: { src: string; duration: number | null }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const total = Math.max(duration ?? 0, 1);

  const toggle = () => {
    const audio = ref.current;
    if (!audio) {
      return;
    }
    if (audio.paused) {
      void audio.play().catch(() => setPlaying(false));
    } else {
      audio.pause();
    }
  };

  return (
    <div className="voice-player">
      <button
        type="button"
        className="voice-toggle"
        onClick={toggle}
        aria-label={playing ? "Pause voice message" : "Play voice message"}
      >
        {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
      </button>
      <input
        type="range"
        className="voice-seek"
        min={0}
        max={total}
        step={0.1}
        value={Math.min(position, total)}
        onChange={(event) => {
          const next = Number(event.target.value);
          setPosition(next);
          if (ref.current) {
            ref.current.currentTime = next;
          }
        }}
        aria-label="Seek voice message"
      />
      <span className="voice-time">
        {formatClock(playing || position ? position : (duration ?? 0))}
      </span>
      <audio
        ref={ref}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
        onEnded={() => setPosition(0)}
      />
    </div>
  );
}
