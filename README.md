# Kchat

Chat over TCP: a FastAPI backend (`backend/`) with a WebSocket for messages, and a
React client (`client/`).

```bash
cd client && npm install && npm run build && cd ..
cd backend && python3 -m uvicorn main:app --host 0.0.0.0 --port 8000
```

## WebSocket protocol

Everything the browser sends to `/ws?token=<token>` is one JSON object with a
`type`. Chat messages travel over this TCP socket; nothing is written to the
database except chat messages.

Client → server:

- `{"type": "ping"}` — keep-alive, answered with `pong`.
- `{"type": "message", "conversationId": <int>, "content": <string>}` — chat message.
- `{"type": "call_offer", "conversationId": <int>, "toUserId": <int>, "callType": "voice" | "video", "sdp": <string>}` — start a 1:1 call.
- `{"type": "call_answer", "toUserId": <int>, "sdp": <string>}` — accept a call.
- `{"type": "ice_candidate", "toUserId": <int>, "candidate": <object>}` — one WebRTC ICE candidate.
- `{"type": "call_reject", "toUserId": <int>}` — decline a call.
- `{"type": "call_end", "toUserId": <int>}` — hang up.

Server → client:

- `{"type": "pong"}`
- `{"type": "presence_list", "userIds": [...]}`, `{"type": "presence", "userId": <int>, "online": <bool>}`
- `{"type": "new_message", "message": {...}}`
- Call frames are forwarded unchanged, plus `"fromUserId"`: `call_offer`,
  `call_answer`, `ice_candidate`, `call_reject`, `call_end`.
- `{"type": "error", "message": <string>}` — the message you sent was refused.
- `{"type": "call_error", "message": <string>}` — a call could not start, for
  example `{"type": "call_error", "message": "User is offline."}`.

Unknown types, missing fields, or a `call_offer` between people who are not both
members of the conversation return an error to the sender and change nothing.

## Calls

Calls are 1:1, in direct messages only. Signaling (offer, answer, ICE candidate,
reject, hang-up) travels over the same TCP WebSocket as chat, while the audio and
video themselves travel peer-to-peer with WebRTC over UDP — the server never sees
or stores media, and calls are not saved as messages.

`GET /api/ice` returns the `iceServers` list from the `ICE_SERVERS` environment
variable (a JSON string, e.g.
`ICE_SERVERS='[{"urls":"stun:stun.example.test:3478"}]'`); without it the
server serves one public STUN server, which is enough for browsers on the same
machine. TURN credentials belong in that variable, never in the code.

Browsers only allow microphone and camera access in a secure context: calls need
HTTPS, except on `localhost`, which browsers treat as secure.

## Lab page (Kazu only)

The Lab page (`Settings` → `Lab`) runs `experiments/udp_tcp_test.py` on the server
and shows the last 10 runs. The "Run with 10% loss" button adds a `netem` qdisc to the
server's loopback interface for the duration of that test only, then removes it.

### One manual step

The server process needs permission to run the two `tc` commands without a password.
Check the actual path first with `which tc` (it is `/usr/sbin/tc` on Debian/Ubuntu),
then run `sudo visudo` and add this line, replacing `<kchat-user>` with the account that
runs the app and `<tc-path>` with the path `which tc` printed:

```
<kchat-user> ALL=(root) NOPASSWD: <tc-path> qdisc add dev lo root netem loss 10%, <tc-path> qdisc del dev lo root
```

With the usual `/usr/sbin/tc` and a `kchat` service account that line is:

```
kchat ALL=(root) NOPASSWD: /usr/sbin/tc qdisc add dev lo root netem loss 10%, /usr/sbin/tc qdisc del dev lo root
```

Check the file with `visudo -c` before exiting. Do not grant general sudo access.

Without this line the Lab page still works: "Run baseline" succeeds, and
"Run with 10% loss" returns an error instead of running the test.
