/** The three bouncing dots shown while someone else is writing. */
export function TypingBubble({ names, showNames }: { names: string[]; showNames: boolean }) {
  if (names.length === 0) {
    return null;
  }
  const label =
    names.length === 1
      ? `${names[0]} is typing`
      : names.length === 2
        ? `${names[0]} and ${names[1]} are typing`
        : "Several people are typing";
  return (
    <div className="message-row theirs typing-row" role="status" aria-label={label}>
      {showNames ? <div className="message-sender">{label}</div> : null}
      <div className="message-bubble typing-bubble" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}
