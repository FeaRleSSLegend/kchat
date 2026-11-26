import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { activityTime, conversationPreview, formatTime } from "../format";
import type { Conversation, User } from "../types";
import { Avatar } from "./Avatar";
import { LogoMark } from "./LogoMark";

type Filter = "all" | "unread" | "groups";

type Props = {
  user: User;
  conversations: Conversation[];
  activeId: number | null;
  unread: Record<number, number>;
  onlineIds: Set<number>;
  loading: boolean;
  onSelect: (conversation: Conversation) => void;
};

export function ChatListColumn({
  user,
  conversations,
  activeId,
  unread,
  onlineIds,
  loading,
  onSelect,
}: Props) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return conversations
      .filter((conversation) => {
        const matchesQuery = !query || conversation.name.toLowerCase().includes(query);
        const matchesFilter =
          filter === "all" ||
          (filter === "unread" && (unread[conversation.id] ?? 0) > 0) ||
          (filter === "groups" && conversation.type === "group");
        return matchesQuery && matchesFilter;
      })
      .sort((a, b) => {
        const byTime = activityTime(b).localeCompare(activityTime(a));
        return byTime !== 0 ? byTime : b.id - a.id;
      });
  }, [conversations, filter, search, unread]);

  return (
    <div className="list-inner">
      <header className="list-header">
        <LogoMark size={28} />
        <h1>Kchat</h1>
      </header>

      <div className="search-field">
        <Search size={18} aria-hidden="true" />
        <input
          type="text"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
          autoComplete="off"
        />
      </div>

      <div className="chip-row" role="group" aria-label="Filter chats">
        <button
          type="button"
          className={`chip ${filter === "all" ? "active" : ""}`}
          onClick={() => setFilter("all")}
        >
          All
        </button>
        <button
          type="button"
          className={`chip ${filter === "unread" ? "active" : ""}`}
          onClick={() => setFilter("unread")}
        >
          Unread
        </button>
        <button
          type="button"
          className={`chip ${filter === "groups" ? "active" : ""}`}
          onClick={() => setFilter("groups")}
        >
          Groups
        </button>
      </div>

      <div className="conversation-list">
        {loading && conversations.length === 0 ? (
          <>
            {[0, 1, 2, 3].map((index) => (
              <div className="skeleton-row" key={index} aria-hidden="true">
                <span className="skeleton skeleton-circle" />
                <span className="skeleton-body">
                  <span className="skeleton skeleton-line" style={{ width: "52%" }} />
                  <span className="skeleton skeleton-line" style={{ width: "76%" }} />
                </span>
              </div>
            ))}
          </>
        ) : visible.length === 0 ? (
          <p className="list-empty">
            {conversations.length === 0
              ? "No chats yet. Start one from the New chat panel."
              : "No chats match your search or filter."}
          </p>
        ) : (
          visible.map((conversation) => {
            const count = unread[conversation.id] ?? 0;
            const isOnline =
              conversation.type === "dm" &&
              conversation.otherUserId !== null &&
              onlineIds.has(conversation.otherUserId);

            return (
              <button
                type="button"
                key={conversation.id}
                className={`conversation-row ${
                  conversation.id === activeId ? "active" : ""
                } ${count > 0 ? "has-unread" : ""}`}
                onClick={() => onSelect(conversation)}
              >
                <Avatar
                  name={conversation.name}
                  size={44}
                  kind={conversation.type === "group" ? "group" : "person"}
                  online={
                    conversation.type === "dm" && conversation.otherUserId !== null
                      ? isOnline
                      : undefined
                  }
                />
                <span className="row-body">
                  <span className="row-top">
                    <span className="row-name">{conversation.name}</span>
                    {conversation.lastMessage ? (
                      <span className="row-time">
                        {formatTime(conversation.lastMessage.createdAt)}
                      </span>
                    ) : null}
                  </span>
                  <span className="row-bottom">
                    <span className="row-preview">
                      {conversationPreview(conversation, user.id)}
                    </span>
                    {count > 0 ? (
                      <span className="unread-badge">
                        {count > 99 ? "99+" : count}
                      </span>
                    ) : null}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
