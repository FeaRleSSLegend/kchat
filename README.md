# Kchat

Chat over TCP: a FastAPI backend (`backend/`) with a WebSocket for messages, and a
React client (`client/`).

```bash
cd client && npm install && npm run build && cd ..
cd backend && python3 -m uvicorn main:app --host 0.0.0.0 --port 8000
```

## WebSocket protocol

Everything the browser sends to `/ws?token=<token>` is one JSON object with a
`type`. Chat messages travel over this TCP socket; the only rows written to the
database are chat messages (with their replies and attachments) and `call_logs`
entries (see Calls).

Client → server:

- `{"type": "ping"}` — keep-alive, answered with `pong`.
- `{"type": "message", "conversationId": <int>, "content": <string>, "replyToId"?: <int>}` — chat message, optionally replying to an earlier one.
- `{"type": "typing", "conversationId": <int>, "typing": <bool>}` — relayed to the other members with `userId` and `username`; never stored.
- `{"type": "call_offer", "conversationId": <int>, "toUserId": <int>, "callType": "voice" | "video", "sdp": <string>}` — start a 1:1 call.
- `{"type": "call_answer", "toUserId": <int>, "sdp": <string>}` — accept a call.
- `{"type": "ice_candidate", "toUserId": <int>, "candidate": <object>}` — one WebRTC ICE candidate.
- `{"type": "call_reject", "toUserId": <int>}` — decline a call.
- `{"type": "call_end", "toUserId": <int>}` — hang up.
- `{"type": "room_join", "conversationId": <int>}` — join (or create) a group's call room.
- `{"type": "room_leave", "conversationId": <int>}` — leave that room.
- `{"type": "room_offer", "conversationId": <int>, "toUserId": <int>, "sdp": <string>}` — mesh offer to one participant.
- `{"type": "room_answer", "conversationId": <int>, "toUserId": <int>, "sdp": <string>}` — mesh answer to one participant.
- `{"type": "room_ice", "conversationId": <int>, "toUserId": <int>, "candidate": <object>}` — one mesh ICE candidate.

Server → client:

- `{"type": "pong"}`
- `{"type": "presence_list", "userIds": [...]}`, `{"type": "presence", "userId": <int>, "online": <bool>}`
- `{"type": "new_message", "message": {...}}`
- Call frames are forwarded unchanged, plus `"fromUserId"`: `call_offer`,
  `call_answer`, `ice_candidate`, `call_reject`, `call_end`.
- `{"type": "call_log", "log": {...}}` — a call finished; every member of the
  conversation gets the saved row (also returned by
  `GET /api/conversations/{id}/calls`).
- `{"type": "room_state", "conversationId": <int>, "participants": [{"userId": <int>, "username": <string>}]}` —
  sent to every group member whenever someone joins or leaves a room (and to
  newly connected sockets for each open room).
- Room frames are forwarded unchanged, plus `"fromUserId"`: `room_offer`,
  `room_answer`, `room_ice` — only between two participants of the same room.
- `{"type": "error", "message": <string>}` — the message you sent was refused.
- `{"type": "call_error", "message": <string>}` — a call could not start, for
  example `{"type": "call_error", "message": "User is offline."}`.

Unknown types, missing fields, or a message between people who are not both
members of the conversation return an error to the sender and change nothing.
Room messages are further checked: only group conversations, only your own
join/leave, and only participants may signal each other (max 8 per room).
Disconnecting removes you from every room and ends your calls.

## Attachments

`POST /api/conversations/{id}/attachments` takes multipart form data (`file`,
and optionally `caption`, `voice`, `duration`, `replyToId`), up to 25 MB. Files
are stored in `backend/uploads/` (back it up together with `chat.db`) and served
from `GET /api/files/{key}`. The key is random and is the only protection on a
file: anyone who has the link can open it. A reverse proxy in front of the app
must allow request bodies of at least 25 MB.

## Calls

Calls are 1:1 in direct messages, plus group call rooms in group chats.
Signaling (offer, answer, ICE candidate, reject, hang-up, room join/leave)
travels over the same TCP WebSocket as chat, while the audio and video
themselves travel peer-to-peer with WebRTC over UDP — the server never sees or
stores media. Calls open in a full-screen call room that can be minimized to keep chatting.
They start with the camera off unless you pick the video button, and the camera
can be turned on or off at any time. Mic and camera state is shared between
peers over a WebRTC data channel, not through the server.

A connected call does not block the chat: messages can be sent
and received during a call.

When a 1:1 call finishes, one `call_logs` row is saved (status `completed`,
`declined`, `missed`, or `failed`; a call nobody answers within 45 seconds is
`missed`) and shown in the chat as a system line such as "Voice call, 7 min",
"Missed video call", or "Declined". Each group room session saves one row per
participant; when the last person leaves, the members see one line such as
"Group call ended, 12 min, 3 people joined." The history comes from
`GET /api/conversations/{id}/calls`, which only members of that conversation
may read.

Group rooms: the header "Start call" button in a group chat joins (and thereby
creates) a room. Everyone in the group sees a banner at the top of the chat
("1 person is in the call. Join the call." / "N people are in the call. Join
the conversation."), and anyone can join or leave freely — joining never rings
anyone. The client keeps one `RTCPeerConnection` per other participant (the
server caps rooms at 8), and the room disappears when its last participant
leaves or disconnects.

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
