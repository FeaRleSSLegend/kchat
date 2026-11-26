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

export type SocketEvent =
  | { type: "presence_list"; userIds: number[] }
  | { type: "presence"; userId: number; online: boolean }
  | { type: "new_message"; message: Message }
  | { type: "error"; message: string }
  | { type: "pong" };
