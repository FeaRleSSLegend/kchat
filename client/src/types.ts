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
  | { type: "pong" };
