import type { AttachmentKind, CallLog, Conversation, Message } from "./types";

/** One line standing in for a message in previews and reply quotes. */
export function messageSummary(
  content: string,
  kind: AttachmentKind | null | undefined,
  name: string | null | undefined,
): string {
  if (!kind) {
    return content;
  }
  const label = {
    image: "📷 Photo",
    video: "🎥 Video",
    voice: "🎤 Voice message",
    audio: "🎵 Audio",
    file: `📄 ${name ?? "File"}`,
  }[kind];
  return content ? `${label}: ${content}` : label;
}

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

export function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return timeFormatter.format(date);
  }
  return `${dateFormatter.format(date)}, ${timeFormatter.format(date)}`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function mergeMessages(...lists: Message[][]): Message[] {
  const byId = new Map<number, Message>();
  for (const list of lists) {
    for (const message of list) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export function conversationPreview(
  conversation: Conversation,
  currentUserId: number,
): string {
  const message = conversation.lastMessage;
  if (!message) {
    return conversation.type === "group" ? "New group" : "No messages yet";
  }
  const text = messageSummary(
    message.content,
    message.attachment?.kind,
    message.attachment?.name,
  );
  if (message.senderId === currentUserId) {
    return `You: ${text}`;
  }
  if (conversation.type === "group") {
    return `${message.senderUsername}: ${text}`;
  }
  return text;
}

export function activityTime(conversation: Conversation): string {
  return conversation.lastMessage?.createdAt ?? conversation.createdAt;
}

export type CallLine = {
  id: string;
  createdAt: string;
  text: string;
};

export function formatCallDuration(seconds: number): string {
  if (seconds < 60) {
    return `${Math.max(0, Math.round(seconds))} sec`;
  }
  return `${Math.max(1, Math.floor(seconds / 60))} min`;
}

export function callLogText(log: CallLog): string {
  const kind = log.callType === "video" ? "video" : "voice";
  switch (log.status) {
    case "declined":
      return "Declined";
    case "missed":
      return `Missed ${kind} call`;
    case "failed":
      return "Call failed";
    default: {
      const label = kind === "video" ? "Video" : "Voice";
      return `${label} call, ${formatCallDuration(log.duration)}`;
    }
  }
}

function timeOf(iso: string): number {
  const value = new Date(iso).getTime();
  return Number.isNaN(value) ? 0 : value;
}

/**
 * The chat-history lines for every finished call in a conversation.
 *
 * 1:1 calls map one row to one line. Group rooms become one line per room:
 * rows from the same room overlap in time, so they cluster together, and a
 * room that is still open is held back until it ends.
 */
export function callLines(logs: CallLog[], groupRoomOpen: boolean): CallLine[] {
  const lines: CallLine[] = [];

  for (const log of logs) {
    if (log.callType !== "group") {
      lines.push({
        id: `calllog-${log.id}`,
        createdAt: log.startedAt,
        text: callLogText(log),
      });
    }
  }

  const rows = logs
    .filter((log) => log.callType === "group")
    .sort((a, b) => timeOf(a.startedAt) - timeOf(b.startedAt));

  const clusters: CallLog[][] = [];
  for (const row of rows) {
    const current = clusters[clusters.length - 1];
    const endsAt = current
      ? Math.max(...current.map((entry) => timeOf(entry.endedAt)))
      : Number.NEGATIVE_INFINITY;
    if (current && timeOf(row.startedAt) <= endsAt) {
      current.push(row);
    } else {
      clusters.push([row]);
    }
  }

  clusters.forEach((cluster, index) => {
    // The open room is not over yet: its line appears when the last one leaves.
    if (groupRoomOpen && index === clusters.length - 1) {
      return;
    }
    const start = Math.min(...cluster.map((entry) => timeOf(entry.startedAt)));
    const end = Math.max(...cluster.map((entry) => timeOf(entry.endedAt)));
    const span = Math.max(0, Math.round((end - start) / 1000));
    const people = new Set(cluster.map((entry) => entry.callerId)).size;
    lines.push({
      id: `groupcall-${cluster[0].id}`,
      createdAt: cluster[0].startedAt,
      text: `Group call ended, ${formatCallDuration(span)}, ${people} ${
        people === 1 ? "person" : "people"
      } joined.`,
    });
  });

  return lines;
}
