import type {
  AuthResponse,
  CallLog,
  Conversation,
  IceConfig,
  LabMode,
  LabRun,
  Message,
  User,
} from "./types";

const BASE = "/api";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function apiErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return "Could not reach the server. Please try again.";
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function detailMessage(data: unknown): string {
  if (data && typeof data === "object" && "detail" in data) {
    const detail = (data as { detail: unknown }).detail;
    if (typeof detail === "string") {
      return detail;
    }
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0] as { msg?: unknown };
      if (typeof first.msg === "string") {
        return first.msg;
      }
    }
  }
  return "Something went wrong. Please try again.";
}

type RequestOptions = {
  method?: "GET" | "POST";
  token?: string | null;
  body?: unknown;
};

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError("Could not reach the server. Please try again.", 0);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(detailMessage(data), response.status);
  }
  return data as T;
}

export const api = {
  signup(username: string, password: string): Promise<AuthResponse> {
    return request<AuthResponse>("/signup", {
      method: "POST",
      body: { username, password },
    });
  },

  login(username: string, password: string): Promise<AuthResponse> {
    return request<AuthResponse>("/login", {
      method: "POST",
      body: { username, password },
    });
  },

  me(token: string): Promise<User> {
    return request<User>("/me", { token });
  },

  conversations(token: string): Promise<Conversation[]> {
    return request<Conversation[]>("/conversations", { token });
  },

  startDm(token: string, username: string): Promise<Conversation> {
    return request<Conversation>("/conversations/dm", {
      method: "POST",
      token,
      body: { username },
    });
  },

  createGroup(token: string, name: string): Promise<Conversation> {
    return request<Conversation>("/groups", {
      method: "POST",
      token,
      body: { name },
    });
  },

  joinGroup(token: string, name: string): Promise<Conversation> {
    return request<Conversation>("/groups/join", {
      method: "POST",
      token,
      body: { name },
    });
  },

  messages(token: string, conversationId: number): Promise<Message[]> {
    return request<Message[]>(`/conversations/${conversationId}/messages`, { token });
  },

  callLogs(token: string, conversationId: number): Promise<CallLog[]> {
    return request<CallLog[]>(`/conversations/${conversationId}/calls`, { token });
  },

  sendMessage(
    token: string,
    conversationId: number,
    content: string,
  ): Promise<Message> {
    return request<Message>(`/conversations/${conversationId}/messages`, {
      method: "POST",
      token,
      body: { content },
    });
  },

  labRun(token: string, mode: LabMode): Promise<LabRun> {
    return request<LabRun>("/lab/run", { method: "POST", token, body: { mode } });
  },

  labResults(token: string): Promise<LabRun[]> {
    return request<LabRun[]>("/lab/results", { token });
  },

  labStatus(token: string): Promise<{ running: boolean }> {
    return request<{ running: boolean }>("/lab/status", { token });
  },

  ice(token: string): Promise<IceConfig> {
    return request<IceConfig>("/ice", { token });
  },
};
