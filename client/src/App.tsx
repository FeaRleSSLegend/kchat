import { useCallback, useEffect, useRef, useState } from "react";
import { CircleUser, MessageCircle, UserPlus, Users, WifiOff } from "lucide-react";
import { api, ApiError, isUnauthorized } from "./api";
import type { UploadOptions } from "./api";
import { CallOverlay } from "./call/CallOverlay";
import { CallRoom } from "./call/CallRoom";
import { useCall } from "./call/useCall";
import { useRoomCall } from "./call/useRoomCall";
import { AuthScreen } from "./components/AuthScreen";
import { Avatar } from "./components/Avatar";
import { ChatListColumn } from "./components/ChatListColumn";
import { ChatPanel } from "./components/ChatPanel";
import { LabPage } from "./components/LabPage";
import { SidePanels } from "./components/SidePanels";
import type { PanelKind } from "./components/SidePanels";
import { activityTime, mergeMessages } from "./format";
import type {
  AuthResponse,
  CallLog,
  CallType,
  Conversation,
  Message,
  RoomParticipant,
  SocketEvent,
  User,
} from "./types";
import { useSocket } from "./useSocket";

const TOKEN_KEY = "kchat_token";

export default function App() {
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem(TOKEN_KEY),
  );
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState("");

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messageError, setMessageError] = useState("");
  const [socketError, setSocketError] = useState("");
  const [onlineIds, setOnlineIds] = useState<Set<number>>(() => new Set());
  const [unread, setUnread] = useState<Record<number, number>>({});
  // Finished calls for the open conversation, shown as system lines.
  const [callLogs, setCallLogs] = useState<CallLog[]>([]);
  // Who is in each group's call room right now, per conversation.
  const [roomStates, setRoomStates] = useState<Record<number, RoomParticipant[]>>({});

  // Who is typing where: conversationId -> userId -> name.
  const [typing, setTyping] = useState<Record<number, Record<number, string>>>({});
  const typingTimersRef = useRef(new Map<string, number>());

  const setUserTyping = useCallback(
    (conversationId: number, userId: number, username: string | null) => {
      const key = `${conversationId}:${userId}`;
      window.clearTimeout(typingTimersRef.current.get(key));
      typingTimersRef.current.delete(key);
      setTyping((previous) => {
        const people = { ...previous[conversationId] };
        if (username === null) {
          if (!(userId in people)) {
            return previous;
          }
          delete people[userId];
        } else {
          people[userId] = username;
        }
        return { ...previous, [conversationId]: people };
      });
      if (username !== null) {
        // Forget them if the "stopped typing" frame never arrives.
        typingTimersRef.current.set(
          key,
          window.setTimeout(() => setUserTyping(conversationId, userId, null), 6000),
        );
      }
    },
    [],
  );

  const [panel, setPanel] = useState<PanelKind | "none">("none");
  const [panelContent, setPanelContent] = useState<PanelKind>("new");
  const [labOpen, setLabOpen] = useState(false);

  const activeIdRef = useRef<number | null>(null);
  const conversationsRef = useRef<Conversation[]>([]);
  const messagesRequestRef = useRef(0);
  // Set once the call engine is mounted; receives the signaling frames.
  const callEventRef = useRef<((event: SocketEvent) => void) | null>(null);
  // Set once the group room engine is mounted; receives room frames.
  const roomEventRef = useRef<((event: SocketEvent) => void) | null>(null);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    const handleVisibility = () => {
      const conversationId = activeIdRef.current;
      if (document.visibilityState !== "visible" || conversationId === null) {
        return;
      }
      setUnread((previous) => {
        if (!(conversationId in previous)) {
          return previous;
        }
        const next = { ...previous };
        delete next[conversationId];
        return next;
      });
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  const unreadTotal = Object.values(unread).reduce(
    (sum, count) => sum + count,
    0,
  );

  useEffect(() => {
    document.title = unreadTotal > 0 ? `(${unreadTotal}) Kchat` : "Kchat";
  }, [unreadTotal]);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
    setConversations([]);
    setConversationsLoading(false);
    setActiveId(null);
    setMessages([]);
    setMessagesLoading(false);
    setMessageError("");
    setSocketError("");
    setOnlineIds(new Set());
    setUnread({});
    setCallLogs([]);
    setRoomStates({});
    setTyping({});
    setBootError("");
    setBooting(false);
    setPanel("none");
    setPanelContent("new");
    setLabOpen(false);
    activeIdRef.current = null;
  }, []);

  const loadConversations = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!token) {
        return;
      }
      if (!options?.silent) {
        setConversationsLoading(true);
      }
      try {
        const list = await api.conversations(token);
        setConversations(list);
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
        }
      } finally {
        if (!options?.silent) {
          setConversationsLoading(false);
        }
      }
    },
    [token, logout],
  );

  const syncConversationPreview = useCallback((message: Message) => {
    setConversations((previous) => {
      let found = false;
      const updated = previous.map((conversation) => {
        if (conversation.id !== message.conversationId) {
          return conversation;
        }
        found = true;
        return { ...conversation, lastMessage: message };
      });
      if (!found) {
        return previous;
      }
      return updated.sort((a, b) => {
        const byTime = activityTime(b).localeCompare(activityTime(a));
        return byTime !== 0 ? byTime : b.id - a.id;
      });
    });
  }, []);

  const handleIncomingMessage = useCallback(
    (message: Message) => {
      const isOpen = activeIdRef.current === message.conversationId;
      if (isOpen) {
        setMessages((previous) => mergeMessages(previous, [message]));
      }

      const countsTowardsUnread =
        message.senderId !== user?.id && (!isOpen || document.hidden);

      if (countsTowardsUnread) {
        setUnread((previous) => ({
          ...previous,
          [message.conversationId]: (previous[message.conversationId] ?? 0) + 1,
        }));
      }

      if (
        conversationsRef.current.some(
          (conversation) => conversation.id === message.conversationId,
        )
      ) {
        syncConversationPreview(message);
      } else {
        if (message.senderId !== user?.id) {
          setUnread((previous) => ({
            ...previous,
            [message.conversationId]: previous[message.conversationId] ?? 1,
          }));
        }
        void loadConversations();
      }
    },
    [user, loadConversations, syncConversationPreview],
  );

  const conversationName = useCallback((conversationId: number): string => {
    const found = conversationsRef.current.find(
      (conversation) => conversation.id === conversationId,
    );
    return found ? found.name : "";
  }, []);

  const handleSocketEvent = useCallback(
    (event: SocketEvent) => {
      switch (event.type) {
        case "presence_list":
          setOnlineIds(new Set(event.userIds));
          break;
        case "presence":
          setOnlineIds((previous) => {
            const next = new Set(previous);
            if (event.online) {
              next.add(event.userId);
            } else {
              next.delete(event.userId);
            }
            return next;
          });
          break;
        case "new_message":
          setSocketError("");
          setUserTyping(event.message.conversationId, event.message.senderId, null);
          handleIncomingMessage(event.message);
          break;
        case "typing":
          setUserTyping(
            event.conversationId,
            event.userId,
            event.typing ? event.username : null,
          );
          break;
        case "error":
          setSocketError(event.message);
          callEventRef.current?.(event);
          roomEventRef.current?.(event);
          break;
        case "call_offer":
        case "call_answer":
        case "ice_candidate":
        case "call_reject":
        case "call_end":
        case "call_error":
          callEventRef.current?.(event);
          break;
        case "call_log":
          setCallLogs((previous) =>
            activeIdRef.current === event.log.conversationId &&
            !previous.some((entry) => entry.id === event.log.id)
              ? [...previous, event.log]
              : previous,
          );
          break;
        case "room_state":
          setRoomStates((previous) => ({
            ...previous,
            [event.conversationId]: event.participants,
          }));
          roomEventRef.current?.(event);
          break;
        case "room_offer":
        case "room_answer":
        case "room_ice":
          roomEventRef.current?.(event);
          break;
        default:
          break;
      }
    },
    [handleIncomingMessage, setUserTyping],
  );

  const openConversation = useCallback(
    async (conversation: Conversation) => {
      const conversationId = conversation.id;
      setActiveId(conversationId);
      activeIdRef.current = conversationId;
      setUnread((previous) => {
        if (!(conversationId in previous)) {
          return previous;
        }
        const next = { ...previous };
        delete next[conversationId];
        return next;
      });
      setMessages([]);
      setMessagesLoading(true);
      setMessageError("");
      setSocketError("");
      setCallLogs([]);

      const requestId = messagesRequestRef.current + 1;
      messagesRequestRef.current = requestId;

      if (!token) {
        setMessagesLoading(false);
        return;
      }

      // Call history is not critical: if it fails, the chat still opens.
      api
        .callLogs(token, conversationId)
        .then((logs) => {
          if (
            messagesRequestRef.current === requestId &&
            activeIdRef.current === conversationId
          ) {
            setCallLogs(logs);
          }
        })
        .catch(() => {
          // Messages matter more than call history.
        });

      try {
        const history = await api.messages(token, conversationId);
        if (
          messagesRequestRef.current === requestId &&
          activeIdRef.current === conversationId
        ) {
          setMessages((previous) => mergeMessages(history, previous));
        }
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
          return;
        }
        if (activeIdRef.current === conversationId) {
          setMessageError("Could not load messages. Try again.");
        }
      } finally {
        if (messagesRequestRef.current === requestId) {
          setMessagesLoading(false);
        }
      }
    },
    [token, logout],
  );

  const handleReconnect = useCallback(() => {
    void loadConversations();
    // Fresh room snapshots arrive from the server on every connect.
    setRoomStates({});

    const conversationId = activeIdRef.current;
    if (conversationId === null || !token) {
      return;
    }

    const requestId = messagesRequestRef.current + 1;
    messagesRequestRef.current = requestId;
    api
      .messages(token, conversationId)
      .then((history) => {
        if (
          activeIdRef.current === conversationId &&
          messagesRequestRef.current === requestId
        ) {
          setMessages((previous) => mergeMessages(history, previous));
        }
      })
      .catch((error: unknown) => {
        if (isUnauthorized(error)) {
          logout();
        }
      });
    api
      .callLogs(token, conversationId)
      .then((logs) => {
        if (
          activeIdRef.current === conversationId &&
          messagesRequestRef.current === requestId
        ) {
          setCallLogs(logs);
        }
      })
      .catch(() => {
        // Call history is not critical.
      });
  }, [token, loadConversations, logout]);

  const { status: socketStatus, send } = useSocket({
    token,
    onEvent: handleSocketEvent,
    onReconnect: handleReconnect,
    onUnauthorized: logout,
  });

  const call = useCall({
    send,
    token,
    meId: user?.id ?? null,
    onlineIds,
    conversationName,
  });

  useEffect(() => {
    callEventRef.current = call.handleEvent;
    return () => {
      callEventRef.current = null;
    };
  }, [call.handleEvent]);

  const room = useRoomCall({
    send,
    token,
    meId: user?.id ?? null,
    socketStatus,
  });

  useEffect(() => {
    roomEventRef.current = room.handleEvent;
    return () => {
      roomEventRef.current = null;
    };
  }, [room.handleEvent]);

  // The header button and the room banner both join (and thereby create)
  // the group's call room.
  // Voice is the default; the video button joins with the camera already on.
  const joinCall = useCallback(
    (withCamera = false) => {
      if (activeId === null) {
        return;
      }
      void room.join(activeId, withCamera);
    },
    [activeId, room.join],
  );

  const startCall = useCallback(
    (conversation: Conversation, callType: CallType) => {
      if (conversation.type !== "dm" || conversation.otherUserId === null) {
        return;
      }
      void call.startCall(
        conversation.id,
        conversation.otherUserId,
        conversation.name,
        callType,
      );
    },
    [call.startCall],
  );

  // Show a message we sent over HTTP without waiting for the socket echo.
  const applySentMessage = useCallback(
    (message: Message) => {
      if (activeIdRef.current === message.conversationId) {
        setMessages((previous) => mergeMessages(previous, [message]));
      }
      if (
        conversationsRef.current.some(
          (conversation) => conversation.id === message.conversationId,
        )
      ) {
        syncConversationPreview(message);
      } else {
        void loadConversations();
      }
    },
    [syncConversationPreview, loadConversations],
  );

  const sendMessage = useCallback(
    async (content: string, replyToId: number | null) => {
      const conversationId = activeIdRef.current;
      if (!token || conversationId === null) {
        throw new ApiError("Select a conversation first.", 400);
      }

      setSocketError("");
      if (send({ type: "message", conversationId, content, replyToId })) {
        return;
      }

      try {
        applySentMessage(
          await api.sendMessage(token, conversationId, content, replyToId),
        );
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
        }
        throw error;
      }
    },
    [token, send, logout, applySentMessage],
  );

  const sendFile = useCallback(
    async (conversationId: number, file: Blob, options: UploadOptions) => {
      if (!token) {
        throw new ApiError("Your session has ended. Please log in again.", 401);
      }
      setSocketError("");
      try {
        applySentMessage(await api.upload(token, conversationId, file, options));
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
        }
        throw error;
      }
    },
    [token, logout, applySentMessage],
  );

  const sendTyping = useCallback(
    (conversationId: number, isTyping: boolean) => {
      send({ type: "typing", conversationId, typing: isTyping });
    },
    [send],
  );

  const openPanel = useCallback((kind: PanelKind) => {
    setPanelContent(kind);
    setPanel(kind);
  }, []);

  const closePanel = useCallback(() => {
    setPanel("none");
  }, []);

  const openLab = useCallback(() => {
    setPanel("none");
    setLabOpen(true);
  }, []);

  const closeLab = useCallback(() => {
    setLabOpen(false);
  }, []);

  const togglePanel = useCallback(
    (kind: PanelKind) => {
      if (panel === kind) {
        closePanel();
        return;
      }
      openPanel(kind);
    },
    [panel, closePanel, openPanel],
  );

  const openNewConversation = useCallback(
    (conversation: Conversation) => {
      closePanel();
      setConversations((previous) => [
        conversation,
        ...previous.filter((item) => item.id !== conversation.id),
      ]);
      void openConversation(conversation);
    },
    [closePanel, openConversation],
  );

  const openConversationFromList = useCallback(
    (conversation: Conversation) => {
      closePanel();
      void openConversation(conversation);
    },
    [closePanel, openConversation],
  );

  const startDm = useCallback(
    async (username: string) => {
      if (!token) {
        throw new ApiError("Your session has ended. Please log in again.", 401);
      }
      try {
        const conversation = await api.startDm(token, username);
        openNewConversation(conversation);
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
        }
        throw error;
      }
    },
    [token, openNewConversation, logout],
  );

  const createGroup = useCallback(
    async (name: string) => {
      if (!token) {
        throw new ApiError("Your session has ended. Please log in again.", 401);
      }
      try {
        const conversation = await api.createGroup(token, name);
        openNewConversation(conversation);
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
        }
        throw error;
      }
    },
    [token, openNewConversation, logout],
  );

  const joinGroup = useCallback(
    async (name: string) => {
      if (!token) {
        throw new ApiError("Your session has ended. Please log in again.", 401);
      }
      try {
        const conversation = await api.joinGroup(token, name);
        openNewConversation(conversation);
      } catch (error) {
        if (isUnauthorized(error)) {
          logout();
        }
        throw error;
      }
    },
    [token, openNewConversation, logout],
  );

  const handleAuthenticated = useCallback((auth: AuthResponse) => {
    localStorage.setItem(TOKEN_KEY, auth.token);
    setBootError("");
    setUser(auth.user);
    setToken(auth.token);
    setBooting(false);
  }, []);

  const closeConversation = useCallback(() => {
    setActiveId(null);
    activeIdRef.current = null;
    setMessageError("");
    setSocketError("");
  }, []);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setBooting(false);
      return;
    }
    if (user) {
      setBooting(false);
      return;
    }

    let cancelled = false;
    setBooting(true);
    api
      .me(token)
      .then((restored) => {
        if (!cancelled) {
          setUser(restored);
          setBootError("");
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        if (isUnauthorized(error)) {
          localStorage.removeItem(TOKEN_KEY);
          setToken(null);
          setUser(null);
        } else {
          setBootError("Could not reach the server. Please refresh to try again.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBooting(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, user]);

  useEffect(() => {
    if (user && token) {
      void loadConversations();
    }
  }, [user, token, loadConversations]);

  if (booting) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">K</div>
        <p>Loading Kchat</p>
      </div>
    );
  }

  if (!user || !token) {
    return (
      <AuthScreen onAuthenticated={handleAuthenticated} externalError={bootError} />
    );
  }

  const activeConversation =
    activeId === null
      ? null
      : conversations.find((conversation) => conversation.id === activeId) ?? null;

  const shownPanelKind: PanelKind =
    panel !== "none" ? panel : panelContent;

  return (
    <div className="app-root">
      {socketStatus !== "open" ? (
        <div className="reconnect-banner" role="status">
          <WifiOff size={16} aria-hidden="true" />
          Reconnecting...
        </div>
      ) : null}

      <div
        className={`app-shell ${activeId !== null ? "chat-open" : ""}`}
        data-view={activeId !== null ? "chat" : "list"}
      >
        <nav className="rail" aria-label="Primary">
          <div className="rail-top">
            <button
              type="button"
              className={`rail-button ${panel === "none" ? "active" : ""}`}
              onClick={closePanel}
              aria-label="Chats"
            >
              <MessageCircle size={22} aria-hidden="true" />
              {unreadTotal > 0 ? (
                <span className="rail-badge">
                  {unreadTotal > 99 ? "99+" : unreadTotal}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className={`rail-button ${panel === "groups" ? "active" : ""}`}
              onClick={() => togglePanel("groups")}
              aria-label="Groups"
            >
              <Users size={22} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`rail-button ${panel === "new" ? "active" : ""}`}
              onClick={() => togglePanel("new")}
              aria-label="New chat"
            >
              <UserPlus size={22} aria-hidden="true" />
            </button>
          </div>
          <div className="rail-bottom">
            <button
              type="button"
              className={`rail-button rail-avatar ${panel === "profile" ? "active" : ""}`}
              onClick={() => togglePanel("profile")}
              aria-label="Profile"
            >
              <Avatar name={user.username} size={44} online={socketStatus === "open"} />
            </button>
          </div>
        </nav>

        <section className="list-column">
          <ChatListColumn
            user={user}
            conversations={conversations}
            activeId={activeId}
            unread={unread}
            onlineIds={onlineIds}
            loading={conversationsLoading}
            onSelect={openConversationFromList}
          />

          <div className={`side-panel ${panel !== "none" ? "open" : ""}`}>
            <SidePanels
              kind={shownPanelKind}
              user={user}
              conversations={conversations}
              connected={socketStatus === "open"}
              onStartDm={startDm}
              onCreateGroup={createGroup}
              onJoinGroup={joinGroup}
              onSelectConversation={openNewConversation}
              onLogout={logout}
              onBack={closePanel}
              onOpenLab={openLab}
            />
          </div>
        </section>

        <ChatPanel
          conversation={activeConversation}
          currentUser={user}
          messages={messages}
          callLogs={callLogs}
          loading={messagesLoading}
          onlineIds={onlineIds}
          error={messageError || socketError}
          callBusy={call.busy}
          roomParticipants={
            activeId !== null ? (roomStates[activeId] ?? null) : null
          }
          roomBusy={room.starting}
          typingNames={activeId !== null ? Object.values(typing[activeId] ?? {}) : []}
          onSend={sendMessage}
          onSendFile={sendFile}
          onTyping={sendTyping}
          onBack={closeConversation}
          onOpenNewChat={() => openPanel("new")}
          onCall={(callType) => {
            if (activeConversation) {
              startCall(activeConversation, callType);
            }
          }}
          onJoinCall={joinCall}
        />

        <nav className="tab-bar" aria-label="Primary">
          <button
            type="button"
            className={`tab-button ${panel === "none" ? "active" : ""}`}
            onClick={closePanel}
            aria-label="Chats"
          >
            <MessageCircle size={22} aria-hidden="true" />
            {unreadTotal > 0 ? (
              <span className="tab-badge">
                {unreadTotal > 99 ? "99+" : unreadTotal}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className={`tab-button ${panel === "groups" ? "active" : ""}`}
            onClick={() => togglePanel("groups")}
            aria-label="Groups"
          >
            <Users size={22} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`tab-button ${panel === "new" ? "active" : ""}`}
            onClick={() => togglePanel("new")}
            aria-label="New chat"
          >
            <UserPlus size={22} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`tab-button ${panel === "profile" ? "active" : ""}`}
            onClick={() => togglePanel("profile")}
            aria-label="Profile"
          >
            <CircleUser size={22} aria-hidden="true" />
          </button>
        </nav>
      </div>

      {call.status !== "idle" ? (
        <CallOverlay
          status={call.status}
          callType={call.callType}
          peerName={call.peerName}
          meName={user.username}
          muted={call.muted}
          camera={call.camera}
          localStream={call.localStream}
          remoteStream={call.remoteStream}
          remoteMedia={call.remoteMedia}
          startedAt={call.startedAt}
          onAccept={() => void call.acceptCall()}
          onDecline={call.declineCall}
          onHangUp={call.hangUp}
          onToggleMute={call.toggleMute}
          onToggleCamera={() => void call.toggleCamera()}
        />
      ) : null}

      {call.notice ? (
        <div className="call-notice" role="alert">
          {call.notice}
        </div>
      ) : null}

      {room.conversationId !== null ? (
        <CallRoom
          title={conversationName(room.conversationId) || "Group call"}
          status={`${(roomStates[room.conversationId] ?? []).length} in the call`}
          participants={[
            {
              key: "local",
              name: user.username,
              label: "You",
              stream: room.localStream,
              camera: room.camera,
              muted: room.muted,
              local: true,
            },
            ...(roomStates[room.conversationId] ?? [])
              .filter((entry) => entry.userId !== user.id)
              .map((entry) => {
                const remote = room.remotes.find((item) => item.userId === entry.userId);
                return {
                  key: `peer-${entry.userId}`,
                  name: entry.username,
                  label: entry.username,
                  stream: remote?.stream ?? null,
                  camera: remote?.camera ?? false,
                  muted: remote?.muted ?? false,
                  local: false,
                };
              }),
          ]}
          muted={room.muted}
          camera={room.camera}
          onToggleMute={room.toggleMute}
          onToggleCamera={() => void room.toggleCamera()}
          onLeave={room.leave}
        />
      ) : null}

      {room.notice ? (
        <div className="call-notice" role="alert">
          {room.notice}
        </div>
      ) : null}

      {labOpen ? (
        <LabPage token={token} onClose={closeLab} onUnauthorized={logout} />
      ) : null}
    </div>
  );
}
