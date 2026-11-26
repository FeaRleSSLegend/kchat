import { useCallback, useEffect, useRef, useState } from "react";
import type { SocketEvent } from "./types";

export type SocketStatus = "connecting" | "open" | "reconnecting" | "closed";

type Options = {
  token: string | null;
  onEvent: (event: SocketEvent) => void;
  onReconnect: () => void;
  onUnauthorized: () => void;
};

export function useSocket({ token, onEvent, onReconnect, onUnauthorized }: Options) {
  const [status, setStatus] = useState<SocketStatus>(token ? "connecting" : "closed");
  const socketRef = useRef<WebSocket | null>(null);
  const eventRef = useRef(onEvent);
  const reconnectRef = useRef(onReconnect);
  const unauthorizedRef = useRef(onUnauthorized);

  useEffect(() => {
    eventRef.current = onEvent;
    reconnectRef.current = onReconnect;
    unauthorizedRef.current = onUnauthorized;
  }, [onEvent, onReconnect, onUnauthorized]);

  useEffect(() => {
    if (!token) {
      socketRef.current = null;
      setStatus("closed");
      return;
    }

    let cancelled = false;
    let attempt = 0;
    let hasConnected = false;
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let pingTimer: number | undefined;

    const stopPing = () => {
      if (pingTimer !== undefined) {
        window.clearInterval(pingTimer);
        pingTimer = undefined;
      }
    };

    const connect = () => {
      if (cancelled) {
        return;
      }

      setStatus(hasConnected || attempt > 0 ? "reconnecting" : "connecting");

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      socket = new WebSocket(url);
      socketRef.current = socket;

      socket.onopen = () => {
        if (cancelled || !socket) {
          return;
        }
        attempt = 0;
        setStatus("open");

        if (hasConnected) {
          reconnectRef.current();
        }
        hasConnected = true;

        pingTimer = window.setInterval(() => {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
          }
        }, 25000);
      };

      socket.onmessage = (event) => {
        if (cancelled) {
          return;
        }
        try {
          const data: unknown = JSON.parse(event.data as string);
          if (data && typeof data === "object" && "type" in data) {
            eventRef.current(data as SocketEvent);
          }
        } catch {
          // Ignore frames that are not valid JSON.
        }
      };

      socket.onclose = (event) => {
        stopPing();
        if (cancelled) {
          return;
        }
        if (event.code === 4001) {
          setStatus("closed");
          unauthorizedRef.current();
          return;
        }

        setStatus("reconnecting");
        const delay = Math.min(1000 * 2 ** attempt, 15000);
        attempt += 1;
        retryTimer = window.setTimeout(connect, delay);
      };

      socket.onerror = () => {
        socket?.close();
      };
    };

    connect();

    return () => {
      cancelled = true;
      stopPing();
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
      socketRef.current = null;
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        socket.close();
      }
    };
  }, [token]);

  const send = useCallback((payload: unknown) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    socket.send(JSON.stringify(payload));
    return true;
  }, []);

  return { status, send };
}
