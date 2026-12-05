import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { FileText, Mic, Paperclip, Send, Trash2, X } from "lucide-react";
import { ApiError, apiErrorMessage } from "../api";
import type { UploadOptions } from "../api";
import { formatClock, messageSummary } from "../format";
import type { Conversation, Message } from "../types";
import { useVoiceRecorder } from "./useVoiceRecorder";

const MAX_FILE_BYTES = 25 * 1024 * 1024;
// Re-announce "typing" this often, and call it stopped after this much silence.
const TYPING_REPEAT_MS = 3000;
const TYPING_IDLE_MS = 4000;

type Props = {
  conversation: Conversation;
  replyingTo: Message | null;
  error: string;
  onCancelReply: () => void;
  onSend: (content: string, replyToId: number | null) => Promise<void>;
  onSendFile: (conversationId: number, file: Blob, options: UploadOptions) => Promise<void>;
  onTyping: (conversationId: number, typing: boolean) => void;
};

function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  const isImage = file.type.startsWith("image/");
  useEffect(() => {
    if (!isImage) {
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file, isImage]);
  return isImage && url ? (
    <img src={url} alt="" className="staged-thumb" />
  ) : (
    <FileText size={20} aria-hidden="true" />
  );
}

// Mounted with key={conversation.id}, so drafts and recordings never carry
// over from one chat to another.
export function Composer({
  conversation,
  replyingTo,
  error,
  onCancelReply,
  onSend,
  onSendFile,
  onTyping,
}: Props) {
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [localError, setLocalError] = useState("");
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastTypingRef = useRef(0);
  const idleTimerRef = useRef<number | undefined>(undefined);
  const typingRef = useRef(onTyping);
  typingRef.current = onTyping;
  const voice = useVoiceRecorder();
  const conversationId = conversation.id;

  const stopTyping = useCallback(() => {
    window.clearTimeout(idleTimerRef.current);
    if (lastTypingRef.current) {
      lastTypingRef.current = 0;
      typingRef.current(conversationId, false);
    }
  }, [conversationId]);

  useEffect(() => stopTyping, [stopTyping]);

  useEffect(() => {
    if (replyingTo) {
      textareaRef.current?.focus();
    }
  }, [replyingTo]);

  const resize = () => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    }
  };

  const changeDraft = (value: string) => {
    setDraft(value);
    resize();
    if (!value.trim()) {
      stopTyping();
      return;
    }
    if (Date.now() - lastTypingRef.current > TYPING_REPEAT_MS) {
      lastTypingRef.current = Date.now();
      onTyping(conversationId, true);
    }
    window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const addFiles = (list: File[]) => {
    const fits = list.filter((file) => file.size > 0 && file.size <= MAX_FILE_BYTES);
    setLocalError(fits.length < list.length ? "Files can be up to 25 MB and not empty." : "");
    setFiles((previous) => [...previous, ...fits]);
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files);
    if (pasted.length > 0) {
      event.preventDefault();
      addFiles(pasted);
    }
  };

  const fail = (cause: unknown) => {
    setLocalError(
      cause instanceof Error && !(cause instanceof ApiError)
        ? cause.message
        : apiErrorMessage(cause),
    );
  };

  const submit = async () => {
    const content = draft.trim();
    if (sending || (!content && files.length === 0)) {
      return;
    }
    const replyToId = replyingTo?.id ?? null;
    const batch = files;
    setSending(true);
    setLocalError("");
    stopTyping();
    setDraft("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "";
    }
    let sentFiles = 0;
    try {
      if (batch.length === 0) {
        await onSend(content, replyToId);
      } else {
        for (const [index, file] of batch.entries()) {
          // The text and the reply go with the first file only.
          await onSendFile(conversationId, file, {
            name: file.name || "pasted-file",
            caption: index === 0 ? content : "",
            replyToId: index === 0 ? replyToId : null,
          });
          sentFiles += 1;
          setFiles((previous) => previous.filter((item) => item !== file));
        }
      }
      onCancelReply();
    } catch (cause) {
      // Keep whatever did not go out, so nothing typed or picked is lost.
      if (sentFiles === 0) {
        setDraft(content);
      }
      fail(cause);
    } finally {
      setSending(false);
    }
  };

  const startRecording = async () => {
    setLocalError("");
    stopTyping();
    try {
      await voice.start();
    } catch (cause) {
      fail(cause);
    }
  };

  const sendRecording = async () => {
    const note = await voice.finish();
    if (!note) {
      return;
    }
    setSending(true);
    try {
      await onSendFile(conversationId, note.blob, {
        name: note.name,
        voice: true,
        duration: note.duration,
        replyToId: replyingTo?.id ?? null,
      });
      onCancelReply();
    } catch (cause) {
      // Keep the recording as a staged file so it can be sent again.
      setFiles((previous) => [
        ...previous,
        new File([note.blob], note.name, { type: note.blob.type }),
      ]);
      fail(cause);
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" && replyingTo) {
      onCancelReply();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    void submit();
  };

  const shownError = localError || error;
  const canSend = draft.trim().length > 0 || files.length > 0;

  return (
    <div className="composer-wrap">
      {shownError ? (
        <p className="composer-error" role="alert">
          {shownError}
        </p>
      ) : null}

      {replyingTo ? (
        <div className="composer-reply">
          <div className="composer-reply-text">
            <strong>Replying to {replyingTo.senderUsername}</strong>
            <span>
              {messageSummary(
                replyingTo.content,
                replyingTo.attachment?.kind,
                replyingTo.attachment?.name,
              )}
            </span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onCancelReply}
            aria-label="Cancel reply"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {files.length > 0 ? (
        <ul className="staged-files">
          {files.map((file, index) => (
            <li key={`${file.name}-${file.lastModified}-${index}`}>
              <Thumbnail file={file} />
              <span>{file.name || "pasted-file"}</span>
              <button
                type="button"
                onClick={() => setFiles(files.filter((_, i) => i !== index))}
                disabled={sending}
                aria-label={`Remove ${file.name}`}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {sending && files.length > 0 ? <p className="composer-note">Uploading...</p> : null}

      {voice.recording ? (
        <div className="composer recording-bar">
          <button
            type="button"
            className="icon-button"
            onClick={voice.cancel}
            aria-label="Discard recording"
          >
            <Trash2 size={18} aria-hidden="true" />
          </button>
          <div className="recording-status" role="status">
            <span className="recording-dot" aria-hidden="true" />
            Recording {formatClock(voice.seconds)}
          </div>
          <button
            type="button"
            className="send-button"
            onClick={() => void sendRecording()}
            aria-label="Send voice message"
          >
            <Send size={18} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <button
            type="button"
            className="icon-button"
            onClick={() => inputRef.current?.click()}
            aria-label="Attach photos, videos or documents"
            title="Attach"
          >
            <Paperclip size={20} aria-hidden="true" />
          </button>
          <textarea
            ref={textareaRef}
            className="composer-input"
            value={draft}
            onChange={(event) => changeDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={`Message ${conversation.name}`}
            aria-label={`Message ${conversation.name}`}
            rows={1}
            maxLength={4000}
          />
          {canSend ? (
            <button
              type="submit"
              className="send-button"
              disabled={sending}
              aria-label="Send message"
            >
              <Send size={18} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className="send-button"
              onClick={() => void startRecording()}
              disabled={sending}
              aria-label="Record voice message"
              title="Record voice message"
            >
              <Mic size={18} aria-hidden="true" />
            </button>
          )}
        </form>
      )}
    </div>
  );
}
