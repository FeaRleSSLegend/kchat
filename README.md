# Kchat

Chat over TCP: a FastAPI backend (`backend/`) with a WebSocket for messages, and a
React client (`client/`).

```bash
cd client && npm install && npm run build && cd ..
cd backend && python3 -m uvicorn main:app --host 0.0.0.0 --port 8000
```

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
