export type User = {
  id: number;
  username: string;
};

export type Conversation = {
  id: number;
  type: "dm" | "group";
  name: string;
  otherUserId: number | null;
  memberCount: number;
  lastMessage: Message | null;
  createdAt: string;
};

export type Message = {
  id: number;
  conversationId: number;
  senderId: number;
  senderUsername: string;
  content: string;
  createdAt: string;
  replyTo: ReplyPreview | null;
  attachment: Attachment | null;
};

export type AttachmentKind = "image" | "video" | "voice" | "audio" | "file";

export type Attachment = {
  url: string;
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
  duration: number | null;
};

export type ReplyPreview = {
  id: number;
  senderUsername: string;
  content: string;
  attachmentKind: AttachmentKind | null;
  attachmentName: string | null;
};

export type AuthResponse = {
  token: string;
  user: User;
};

export type LabStats = {
  sent: number;
  received: number;
  lost: number;
  out_of_order: number;
  avg_latency_ms: number | null;
  max_latency_ms: number | null;
  missing: number[];
  tcp_recv_calls?: number;
};

export type LabResult = {
  tcp: LabStats;
  udp: LabStats;
  tcp_recv_calls?: number;
};

export type LabMode = "baseline" | "loss";

export type LabRun = {
  id: number;
  mode: LabMode;
  finishedAt: string;
  result: LabResult;
};

export type CallType = "voice" | "video";

export type CallStatus = "idle" | "outgoing" | "incoming" | "active";

export type IceConfig = {
  iceServers: RTCIceServer[];
};

export type CallLogStatus = "completed" | "declined" | "missed" | "failed";

// One row from GET /api/conversations/{id}/calls. Group rows use
// callType "group", store the participant in callerId, and leave calleeId null.
export type CallLog = {
  id: number;
  conversationId: number;
  callerId: number;
  calleeId: number | null;
  callType: CallType | "group";
  status: CallLogStatus;
  startedAt: string;
  endedAt: string;
  duration: number;
};

export type RoomParticipant = {
  userId: number;
  username: string;
};

export type SocketEvent =
  | { type: "presence_list"; userIds: number[] }
  | { type: "presence"; userId: number; online: boolean }
  | { type: "new_message"; message: Message }
  | { type: "error"; message: string }
  | {
      type: "call_offer";
      fromUserId: number;
      conversationId: number;
      callType: CallType;
      sdp: string;
    }
  | { type: "call_answer"; fromUserId: number; sdp: string }
  | { type: "ice_candidate"; fromUserId: number; candidate: RTCIceCandidateInit }
  | { type: "call_reject"; fromUserId: number }
  | { type: "call_end"; fromUserId: number }
  | { type: "call_error"; message: string }
  | { type: "call_log"; log: CallLog }
  | {
      type: "room_state";
      conversationId: number;
      participants: RoomParticipant[];
    }
  | {
      type: "room_offer";
      fromUserId: number;
      conversationId: number;
      sdp: string;
    }
  | {
      type: "room_answer";
      fromUserId: number;
      conversationId: number;
      sdp: string;
    }
  | {
      type: "room_ice";
      fromUserId: number;
      conversationId: number;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: "typing";
      conversationId: number;
      userId: number;
      username: string;
      typing: boolean;
    }
  | { type: "pong" };
