import { Download, FileText, Reply } from "lucide-react";
import { formatTime, messageSummary } from "../format";
import type { Attachment, Message } from "../types";
import { VoicePlayer } from "./VoicePlayer";

type Props = {
  message: Message;
  mine: boolean;
  grouped: boolean;
  showSender: boolean;
  highlighted: boolean;
  onReply: (message: Message) => void;
  onJumpTo: (messageId: number) => void;
  onMediaLoad: () => void;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AttachmentView({
  attachment,
  onMediaLoad,
}: {
  attachment: Attachment;
  onMediaLoad: () => void;
}) {
  switch (attachment.kind) {
    case "image":
      return (
        <a href={attachment.url} target="_blank" rel="noreferrer">
          <img
            className="attachment-media"
            src={attachment.url}
            alt={attachment.name}
            onLoad={onMediaLoad}
          />
        </a>
      );
    case "video":
      return (
        <video
          className="attachment-media"
          src={attachment.url}
          controls
          playsInline
          preload="metadata"
          onLoadedMetadata={onMediaLoad}
        />
      );
    case "voice":
      return <VoicePlayer src={attachment.url} duration={attachment.duration} />;
    case "audio":
      return (
        <audio className="attachment-audio" src={attachment.url} controls preload="metadata" />
      );
    default:
      return (
        <a className="attachment-file" href={attachment.url} download={attachment.name}>
          <FileText size={22} aria-hidden="true" />
          <span className="attachment-file-info">
            <span className="attachment-file-name">{attachment.name}</span>
            <span className="attachment-file-size">{formatSize(attachment.size)}</span>
          </span>
          <Download size={16} aria-hidden="true" />
        </a>
      );
  }
}

export function MessageBubble({
  message,
  mine,
  grouped,
  showSender,
  highlighted,
  onReply,
  onJumpTo,
  onMediaLoad,
}: Props) {
  const { replyTo, attachment } = message;
  return (
    <div
      id={`message-${message.id}`}
      className={`message-row ${mine ? "mine" : "theirs"} ${grouped ? "grouped" : ""} ${
        highlighted ? "highlighted" : ""
      }`}
    >
      {showSender ? <div className="message-sender">{message.senderUsername}</div> : null}
      <div className="message-line">
        <div className="message-bubble">
          {replyTo ? (
            <button type="button" className="reply-quote" onClick={() => onJumpTo(replyTo.id)}>
              <strong>{replyTo.senderUsername}</strong>
              <span>
                {messageSummary(replyTo.content, replyTo.attachmentKind, replyTo.attachmentName)}
              </span>
            </button>
          ) : null}
          {attachment ? (
            <AttachmentView attachment={attachment} onMediaLoad={onMediaLoad} />
          ) : null}
          {message.content ? <span className="message-text">{message.content}</span> : null}
          <time className="message-time" dateTime={message.createdAt}>
            {formatTime(message.createdAt)}
          </time>
        </div>
        <button
          type="button"
          className="reply-button"
          onClick={() => onReply(message)}
          aria-label={`Reply to ${message.senderUsername}`}
          title="Reply"
        >
          <Reply size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
