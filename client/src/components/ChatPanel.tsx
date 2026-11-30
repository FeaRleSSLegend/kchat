import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ArrowLeft, Phone, Send, UserPlus, Video } from "lucide-react";
import { apiErrorMessage } from "../api";
import { callLines, formatTime } from "../format";
import type { CallLine } from "../format";
import type {
  CallLog,
  CallType,
  Conversation,
  Message,
  RoomParticipant,
  User,
} from "../types";
import { Avatar } from "./Avatar";

type Props = {
  conversation: Conversation | null;
  currentUser: User;
  messages: Message[];
  callLogs: CallLog[];
  loading: boolean;
  onlineIds: Set<number>;
  error: string;
  callBusy: boolean;
  roomParticipants: RoomParticipant[] | null;
  roomBusy: boolean;
  onSend: (content: string) => Promise<void>;
  onBack: () => void;
  onOpenNewChat: () => void;
  onCall: (callType: CallType) => void;
  onJoinCall: () => void;
};

type RenderItem =
  | { kind: "date"; key: string; label: string }
  | { kind: "call"; key: string; label: string }
  | { kind: "message"; key: string; message: Message; grouped: boolean };

function dayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dateLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfMessage = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  );
  const diffDays = Math.round(
    (startOfToday.getTime() - startOfMessage.getTime()) / 86400000,
  );
  if (diffDays === 0) {
    return "Today";
  }
  if (diffDays === 1) {
    return "Yesterday";
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function ChatPanel({
  conversation,
  currentUser,
  messages,
  callLogs,
  loading,
  onlineIds,
  error,
  callBusy,
  roomParticipants,
  roomBusy,
  onSend,
  onBack,
  onOpenNewChat,
  onCall,
  onJoinCall,
}: Props) {
  const [draft, setDraft] = useState("");
  const [localError, setLocalError] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const conversationId = conversation?.id ?? null;

  useEffect(() => {
    setDraft("");
    setLocalError("");
  }, [conversationId]);

  // Finished calls as chat-history lines. A group room that is still open
  // is held back until its last participant leaves.
  const historyLines = useMemo(
    () => callLines(callLogs, (roomParticipants?.length ?? 0) > 0),
    [callLogs, roomParticipants],
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, historyLines, loading, conversationId]);

  const renderItems = useMemo(() => {
    type Entry = {
      time: string;
      kind: "message" | "call";
      message: Message | null;
      line: CallLine | null;
    };
    const entries: Entry[] = [
      ...messages.map((message) => ({
        time: message.createdAt,
        kind: "message" as const,
        message,
        line: null,
      })),
      ...historyLines.map((line) => ({
        time: line.createdAt,
        kind: "call" as const,
        message: null,
        line,
      })),
    ];
    entries.sort((a, b) => {
      if (a.time !== b.time) {
        return a.time < b.time ? -1 : 1;
      }
      return a.kind === b.kind ? 0 : a.kind === "message" ? -1 : 1;
    });

    const items: RenderItem[] = [];
    let previous: Message | null = null;
    let lastDay: string | null = null;

    for (const entry of entries) {
      const day = dayKey(entry.time);
      if (day !== lastDay) {
        const marker = entry.kind === "message" ? entry.message!.id : entry.line!.id;
        items.push({
          kind: "date",
          key: `date-${day}-${marker}`,
          label: dateLabel(entry.time),
        });
        lastDay = day;
        previous = null;
      }

      if (entry.kind === "call") {
        items.push({ kind: "call", key: entry.line!.id, label: entry.line!.text });
        // A call line splits message grouping, like WhatsApp does.
        previous = null;
        continue;
      }

      const message = entry.message!;
      const grouped = previous !== null && previous.senderId === message.senderId;
      items.push({ kind: "message", key: `message-${message.id}`, message, grouped });
      previous = message;
    }
    return items;
  }, [messages, historyLines]);

  const resizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  const submit = async () => {
    if (!conversation || sending) {
      return;
    }
    const content = draft.trim();
    if (!content) {
      return;
    }

    setSending(true);
    setLocalError("");
    setDraft("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "";
    }
    try {
      await onSend(content);
    } catch (sendError) {
      setDraft(content);
      setLocalError(apiErrorMessage(sendError));
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) {
      return;
    }
    if (event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    void submit();
  };

  const isDm = conversation?.type === "dm";
  const isGroup = conversation?.type === "group";
  const isOnline =
    isDm &&
    conversation?.otherUserId != null &&
    onlineIds.has(conversation.otherUserId);
  const canCall =
    isDm && conversation != null && conversation.otherUserId !== null;
  const inRoom =
    roomParticipants?.some((entry) => entry.userId === currentUser.id) ?? false;
  const shownError = error || localError;

  return (
    <section className="chat-panel">
      <header className="chat-header">
        <button
          type="button"
          className="icon-button back-button"
          onClick={onBack}
          aria-label="Back to chats"
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </button>

        {conversation ? (
          <>
            <Avatar
              name={conversation.name}
              size={44}
              kind={conversation.type === "group" ? "group" : "person"}
              online={isDm ? isOnline : undefined}
            />
            <div className="chat-title">
              <h1>{conversation.name}</h1>
              <p>
                {conversation.type === "group"
                  ? `${conversation.memberCount} ${
                      conversation.memberCount === 1 ? "member" : "members"
                    }`
                  : isOnline
                    ? "Online"
                    : "Offline"}
              </p>
            </div>

            {canCall ? (
              <div className="chat-actions">
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => onCall("voice")}
                  disabled={callBusy}
                  aria-label={`Start a voice call with ${conversation.name}`}
                >
                  <Phone size={20} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => onCall("video")}
                  disabled={callBusy}
                  aria-label={`Start a video call with ${conversation.name}`}
                >
                  <Video size={20} aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {isGroup ? (
              <div className="chat-actions">
                <button
                  type="button"
                  className="icon-button"
                  onClick={onJoinCall}
                  disabled={roomBusy || inRoom}
                  aria-label="Start call"
                  title="Start call"
                >
                  <Phone size={20} aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </header>

      {isGroup && roomParticipants && roomParticipants.length > 0 ? (
        <div className="room-banner" role="status">
          <button
            type="button"
            className="room-banner-button"
            onClick={onJoinCall}
            disabled={roomBusy || inRoom}
          >
            {roomParticipants.length === 1
              ? `${roomParticipants[0].username} is in the call. Join the call.`
              : `${roomParticipants.length} people are in the call. Join the conversation.`}
          </button>
        </div>
      ) : null}

      <div className="message-list" role="log" aria-live="polite">
        {!conversation ? (
          <div className="chat-empty">
            <div className="empty-illustration" aria-hidden="true">
              <svg width="96" height="96" viewBox="0 0 96 96" fill="none">
                <path
                  d="M22 30l14 10-16 8z"
                  fill="var(--primary-soft)"
                  stroke="var(--primary)"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                <path
                  d="M74 30l-14 10 16 8z"
                  fill="var(--primary-soft)"
                  stroke="var(--primary)"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                <path
                  d="M48 28l26 42a4 4 0 0 1-3 6H25a4 4 0 0 1-3-6z"
                  fill="#ffffff"
                  stroke="var(--primary)"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                <circle cx="40" cy="56" r="3.5" fill="var(--primary)" />
                <circle cx="66" cy="56" r="3.5" fill="var(--primary)" />
                <path
                  d="M53 64l7 8h-14z"
                  fill="var(--primary)"
                />
              </svg>
            </div>
            <h2>Pick a chat or start a new one</h2>
            <button type="button" className="primary-button" onClick={onOpenNewChat}>
              <UserPlus size={18} aria-hidden="true" />
              Start a chat
            </button>
          </div>
        ) : loading && messages.length === 0 ? (
          <div className="message-status">Loading messages...</div>
        ) : messages.length === 0 && historyLines.length === 0 ? (
          <div className="message-status">
            No messages yet. Say hello to {conversation.name}.
          </div>
        ) : (
          renderItems.map((item) =>
            item.kind === "date" ? (
              <div className="date-separator" key={item.key}>
                <span>{item.label}</span>
              </div>
            ) : item.kind === "call" ? (
              <div className="call-line" key={item.key}>
                <span>{item.label}</span>
              </div>
            ) : (
              <div
                key={item.key}
                className={`message-row ${
                  item.message.senderId === currentUser.id ? "mine" : "theirs"
                } ${item.grouped ? "grouped" : ""}`}
              >
                {conversation.type === "group" && !item.grouped ? (
                  <div className="message-sender">{item.message.senderUsername}</div>
                ) : null}
                <div className="message-bubble">
                  <span className="message-text">{item.message.content}</span>
                  <time className="message-time" dateTime={item.message.createdAt}>
                    {formatTime(item.message.createdAt)}
                  </time>
                </div>
              </div>
            ),
          )
        )}
        <div ref={bottomRef} />
      </div>

      {conversation ? (
        <div className="composer-wrap">
          {shownError ? (
            <p className="composer-error" role="alert">
              {shownError}
            </p>
          ) : null}
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <textarea
              ref={textareaRef}
              className="composer-input"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                resizeTextarea();
              }}
              onKeyDown={handleKeyDown}
              placeholder={`Message ${conversation.name}`}
              aria-label={`Message ${conversation.name}`}
              rows={1}
              maxLength={4000}
            />
            <button
              type="submit"
              className="send-button"
              disabled={sending || !draft.trim()}
              aria-label="Send message"
            >
              <Send size={18} aria-hidden="true" />
            </button>
          </form>
        </div>
      ) : null}
    </section>
  );
}
