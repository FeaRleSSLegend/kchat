"""TCP vs UDP comparison for the Kchat report.

Sends N numbered messages over TCP and over UDP on this machine (localhost),
then reports how many arrived, which were lost, how many arrived out of order,
and the latency. Run it once normally and once with packet loss added by
Linux tc netem to see the difference.

    python3 udp_tcp_test.py                 # 100 messages each
    python3 udp_tcp_test.py --n 200         # more messages
    python3 udp_tcp_test.py --json          # one JSON object instead of text

TCP uses port 9998 and UDP uses port 9999.
"""
import argparse
import json
import socket
import statistics
import threading
import time

HOST = "127.0.0.1"
TCP_PORT = 9998
UDP_PORT = 9999


def make_message(seq: int) -> bytes:
    """One message: its sequence number and the time it was sent."""
    return json.dumps({"seq": seq, "t": time.perf_counter()}).encode()


# ---------- UDP ----------

def udp_receiver(n: int, results: dict, ready: threading.Event) -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind((HOST, UDP_PORT))
    sock.settimeout(3.0)  # stop waiting 3 s after the last datagram
    ready.set()
    got = []
    try:
        while len(got) < n:
            data, _ = sock.recvfrom(2048)  # one datagram = one message
            msg = json.loads(data)
            got.append((msg["seq"], time.perf_counter() - msg["t"]))
    except socket.timeout:
        pass  # anything not here by now is lost: UDP never resends it
    sock.close()
    results["udp"] = got


def udp_sender(n: int, gap: float) -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    for seq in range(1, n + 1):
        sock.sendto(make_message(seq), (HOST, UDP_PORT))
        time.sleep(gap)
    sock.close()


# ---------- TCP ----------

def tcp_receiver(n: int, results: dict, ready: threading.Event) -> None:
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind((HOST, TCP_PORT))
    server.listen(1)
    ready.set()
    conn, _ = server.accept()
    buffer = b""
    got = []
    reads = 0
    while len(got) < n:
        chunk = conn.recv(4096)  # may hold part of a message, or several
        if not chunk:
            break
        reads += 1
        buffer += chunk
        # Framing: each message ends with a newline, so split on it.
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            msg = json.loads(line)
            got.append((msg["seq"], time.perf_counter() - msg["t"]))
    conn.close()
    server.close()
    results["tcp"] = got
    results["tcp_reads"] = reads


def tcp_sender(n: int, gap: float) -> None:
    sock = socket.create_connection((HOST, TCP_PORT))
    for seq in range(1, n + 1):
        sock.sendall(make_message(seq) + b"\n")
        time.sleep(gap)
    sock.close()


# ---------- run and report ----------

def run(name: str, receiver, sender, n: int, gap: float, results: dict) -> None:
    ready = threading.Event()
    thread = threading.Thread(target=receiver, args=(n, results, ready))
    thread.start()
    ready.wait()
    sender(n, gap)
    thread.join()


def stats(got: list, n: int) -> dict:
    """The numbers for one protocol: how much arrived, in order, and how late."""
    seqs = [seq for seq, _ in got]
    missing = sorted(set(range(1, n + 1)) - set(seqs))
    out_of_order = sum(1 for a, b in zip(seqs, seqs[1:]) if b < a)
    lat = [latency * 1000 for _, latency in got]
    return {
        "sent": n,
        "received": len(got),
        "lost": len(missing),
        "out_of_order": out_of_order,
        "avg_latency_ms": round(statistics.mean(lat), 2) if lat else None,
        "max_latency_ms": round(max(lat), 2) if lat else None,
        "missing": missing,
    }


def report(name: str, got: list, n: int) -> None:
    numbers = stats(got, n)
    avg = "-" if numbers["avg_latency_ms"] is None else f"{numbers['avg_latency_ms']:.2f}"
    peak = "-" if numbers["max_latency_ms"] is None else f"{numbers['max_latency_ms']:.2f}"
    print(f"{name}: sent {numbers['sent']}, received {numbers['received']}, "
          f"lost {numbers['lost']}, out of order {numbers['out_of_order']}, "
          f"avg latency {avg} ms, max latency {peak} ms")
    if numbers["missing"]:
        print(f"  missing sequence numbers: {numbers['missing']}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--n", type=int, default=100, help="messages per protocol")
    parser.add_argument("--gap", type=float, default=0.01, help="seconds between messages")
    parser.add_argument("--json", action="store_true",
                        help="print one JSON object instead of the text report")
    args = parser.parse_args()

    results: dict = {}
    run("TCP", tcp_receiver, tcp_sender, args.n, args.gap, results)
    run("UDP", udp_receiver, udp_sender, args.n, args.gap, results)

    if args.json:
        tcp = stats(results["tcp"], args.n)
        tcp["tcp_recv_calls"] = results["tcp_reads"]
        print(json.dumps({
            "tcp": tcp,
            "udp": stats(results["udp"], args.n),
            "tcp_recv_calls": results["tcp_reads"],
        }))
        return

    print()
    report("TCP", results["tcp"], args.n)
    print(f"  TCP recv() calls: {results['tcp_reads']} for {len(results['tcp'])} messages "
          f"(messages split or combined across reads, rebuilt by newline framing)")
    report("UDP", results["udp"], args.n)


if __name__ == "__main__":
    main()