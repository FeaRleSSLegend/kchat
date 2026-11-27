import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, FlaskConical, LoaderCircle, Play } from "lucide-react";
import { api, apiErrorMessage, isUnauthorized } from "../api";
import { formatTime } from "../format";
import type { LabMode, LabRun, LabStats } from "../types";

type Props = {
  token: string;
  onClose: () => void;
  onUnauthorized: () => void;
};

type ProtocolRow = { protocol: "TCP" | "UDP"; stats: LabStats };

const COLUMNS = [
  "Protocol",
  "Condition",
  "Sent",
  "Received",
  "In order",
  "Avg latency (ms)",
  "Max latency (ms)",
  "Recovery",
];

function conditionLabel(mode: LabMode): string {
  return mode === "loss" ? "10% loss" : "Baseline";
}

function recovery(
  protocol: "TCP" | "UDP",
  stats: LabStats,
  mode: LabMode,
): string {
  if (stats.received < stats.sent) {
    return protocol === "TCP" ? "Incomplete" : "Not recovered";
  }
  if (protocol === "UDP") {
    return stats.lost > 0 ? "Not recovered" : "No loss";
  }
  return stats.lost > 0 || mode === "loss" ? "Recovered (retransmits)" : "No loss";
}

function cell(value: number | null): string {
  return value === null ? "—" : String(value);
}

export function LabPage({ token, onClose, onUnauthorized }: Props) {
  const [runs, setRuns] = useState<LabRun[]>([]);
  // A run can be started here (local) or in another tab (server status); a stale
  // status reply must never re-enable the buttons while a local run is active.
  const [localRunning, setLocalRunning] = useState(false);
  const [serverRunning, setServerRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const running = localRunning || serverRunning;

  const refresh = useCallback(async () => {
    try {
      const [stored, status] = await Promise.all([
        api.labResults(token),
        api.labStatus(token),
      ]);
      setRuns(stored);
      setServerRunning(status.running);
    } catch (loadError) {
      if (isUnauthorized(loadError)) {
        onUnauthorized();
        return;
      }
      setError(apiErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [token, onUnauthorized]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // While another tab runs a test, keep asking until the server is free again.
  useEffect(() => {
    if (!serverRunning || localRunning) {
      return;
    }
    const timer = window.setInterval(() => {
      void refresh();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [serverRunning, localRunning, refresh]);

  const run = useCallback(
    async (mode: LabMode) => {
      if (running) {
        return;
      }
      setLocalRunning(true);
      setError("");
      try {
        const record = await api.labRun(token, mode);
        setRuns((previous) => [
          record,
          ...previous.filter((item) => item.id !== record.id),
        ]);
      } catch (runError) {
        if (isUnauthorized(runError)) {
          onUnauthorized();
          return;
        }
        setError(apiErrorMessage(runError));
      } finally {
        setLocalRunning(false);
        void refresh();
      }
    },
    [running, token, refresh, onUnauthorized],
  );

  return (
    <div className="lab-page">
      <header className="lab-header">
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="Back"
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </button>
        <h2>Lab</h2>
        <FlaskConical size={18} aria-hidden="true" className="lab-header-mark" />
      </header>

      <div className="lab-body">
        <div className="lab-content">
          <p className="lab-note">
            These runs execute <code>experiments/udp_tcp_test.py</code> on the{" "}
            <strong>server</strong> that runs Kchat, sending 100 messages per protocol
            over its loopback interface. "Run with 10% loss" adds a{" "}
            <code>tc netem</code> loss rule to the server's loopback interface{" "}
            <strong>for this test only</strong> and removes it as soon as the run
            finishes — it affects only this test traffic, never chat messages or any
            other traffic.
          </p>

          <div className="lab-controls">
            <button
              type="button"
              className="primary-button"
              onClick={() => void run("baseline")}
              disabled={running}
            >
              <Play size={16} aria-hidden="true" />
              Run baseline
            </button>
            <button
              type="button"
              className="lab-button-secondary"
              onClick={() => void run("loss")}
              disabled={running}
            >
              <Play size={16} aria-hidden="true" />
              Run with 10% loss
            </button>
            {running ? (
              <span className="lab-running" role="status">
                <LoaderCircle size={16} aria-hidden="true" className="spin" />
                Running...
              </span>
            ) : null}
          </div>

          {error ? <p className="inline-error">{error}</p> : null}

          <section className="lab-section">
            <h3 className="panel-heading">Last 10 runs</h3>
            {loading ? (
              <p className="lab-empty">Loading results…</p>
            ) : runs.length === 0 ? (
              <p className="lab-empty">No runs yet. Start with a baseline run.</p>
            ) : (
              <div className="lab-runs">
                {runs.map((runRecord) => (
                  <RunCard key={runRecord.id} run={runRecord} />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function RunCard({ run: runRecord }: { run: LabRun }) {
  const mode = runRecord.mode;
  const rows: ProtocolRow[] = [
    { protocol: "TCP", stats: runRecord.result.tcp },
    { protocol: "UDP", stats: runRecord.result.udp },
  ];
  const missing = runRecord.result.udp?.missing ?? [];
  const recvCalls = runRecord.result.tcp_recv_calls;

  return (
    <article className="lab-run">
      <header className="lab-run-head">
        <span className={`lab-mode-badge lab-mode-${mode}`}>
          {conditionLabel(mode)}
        </span>
        <span className="lab-run-time">{formatTime(runRecord.finishedAt)}</span>
      </header>

      <div className="lab-table-wrap">
        <table className="lab-table">
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.protocol}>
                <td>{row.protocol}</td>
                <td>{conditionLabel(runRecord.mode)}</td>
                <td>{cell(row.stats.sent)}</td>
                <td>{cell(row.stats.received)}</td>
                <td>{cell(row.stats.received - row.stats.out_of_order)}</td>
                <td>{cell(row.stats.avg_latency_ms)}</td>
                <td>{cell(row.stats.max_latency_ms)}</td>
                <td>{recovery(row.protocol, row.stats, runRecord.mode)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="lab-missing">
        UDP missing sequence numbers:{" "}
        {missing.length === 0 ? (
          "none"
        ) : (
          <span className="lab-missing-list">
            {missing.map((seq) => (
              <span className="lab-chip" key={seq}>
                {seq}
              </span>
            ))}
          </span>
        )}
      </p>

      {typeof recvCalls === "number" ? (
        <p className="lab-footnote">
          TCP recv() calls: {recvCalls} (messages split or combined across reads,
          rebuilt by newline framing)
        </p>
      ) : null}
    </article>
  );
}
