import { Users } from "lucide-react";
import { initials } from "../format";

const PALETTE: Array<{ bg: string; fg: string }> = [
  { bg: "#d6ecf8", fg: "#1b6a96" },
  { bg: "#fde0d9", fg: "#a3391c" },
  { bg: "#d5f1e4", fg: "#17694a" },
  { bg: "#e4defa", fg: "#4b3aa0" },
  { bg: "#fbeccb", fg: "#8a5a0b" },
  { bg: "#fbdbe6", fg: "#a02a57" },
  { bg: "#cdeeee", fg: "#12696b" },
  { bg: "#e4f1c8", fg: "#4c6a12" },
];

function colorIndex(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  }
  return (hash >>> 0) % PALETTE.length;
}

type Props = {
  name: string;
  size?: number;
  kind?: "person" | "group";
  online?: boolean;
};

export function Avatar({
  name,
  size = 44,
  kind = "person",
  online,
}: Props) {
  const pair = PALETTE[colorIndex(name)];
  return (
    <span className="avatar-wrap" style={{ width: size, height: size }}>
      <span
        className="avatar"
        style={{
          width: size,
          height: size,
          background: pair.bg,
          color: pair.fg,
          fontSize: Math.round(size * 0.38),
        }}
      >
        {kind === "group" ? (
          <Users size={Math.round(size * 0.46)} aria-hidden="true" />
        ) : (
          initials(name)
        )}
      </span>
      {online !== undefined ? (
        <span
          className={`presence-dot ${online ? "" : "presence-dot-offline"}`}
          aria-label={online ? "Online" : "Offline"}
        />
      ) : null}
    </span>
  );
}
