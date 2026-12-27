import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getExecutionDetail, getHistoryPage, type HistoryCursor, type TimelineCursor, type HistoryPage } from "../lib/storage/execution-history";
import { getActiveExecutionsSnapshot, requestExecutionCancellation, subscribeToActiveExecutions } from "../lib/engine/execution-control";
import { SavedExecutionFeedback, useSavedExecution } from "../components/SavedExecutionFeedback";
import { DEFAULT_EXECUTION_TIMEOUT_MS } from "../lib/engine/execution-timeout";
import "./HistoryPage.css";

export function HistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("executionId") ?? "";
  const [cursor, setCursor] = useState<HistoryCursor>();
  const [previous, setPrevious] = useState<Array<HistoryCursor | undefined>>([]);
  const [page, setPage] = useState<HistoryPage>();
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof getExecutionDetail>>>();
  const [detailCursor, setDetailCursor] = useState<TimelineCursor>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelStatus, setCancelStatus] = useState("");
  const { coordinator, snapshot } = useSavedExecution();
  const active = useSyncExternalStore(subscribeToActiveExecutions, getActiveExecutionsSnapshot, getActiveExecutionsSnapshot);

  useEffect(() => {
    let current = true;
    setError("");
    void getHistoryPage({ cursor }).then((next) => { if (current) setPage(next); })
      .catch(() => { if (current) { setPage(undefined); setError("Run history could not be loaded."); } });
    return () => { current = false; };
  }, [cursor, refresh, active]);

  useEffect(() => {
    let current = true;
    setDetail(undefined);
    if (!selectedId) return;
    void getExecutionDetail(selectedId, { cursor: detailCursor }).then((next) => {
      if (current) { setDetail(next); if (!next) setError("This execution was not found."); }
    }).catch(() => { if (current) setError("Run detail could not be loaded."); });
    return () => { current = false; };
  }, [selectedId, detailCursor, refresh, active]);

  const select = useCallback((id: string) => {
    setDetailCursor(undefined);
    setCancelStatus("");
    setSearchParams({ executionId: id });
  }, [setSearchParams]);

  const cancel = async () => {
    if (cancelBusy || !selectedId) return;
    setCancelBusy(true);
    try {
      const result = await requestExecutionCancellation(selectedId);
      setCancelStatus(result.outcome === "accepted" || result.outcome === "already_requested"
        ? "Cancellation requested for this exact execution. Await its terminal result."
        : "Cancellation could not be confirmed for this execution. Refresh its status.");
    } catch { setCancelStatus("Cancellation could not be confirmed for this execution. Refresh its status."); }
    finally { setCancelBusy(false); setRefresh((value) => value + 1); }
  };
  const selectedActive = active.some((execution) => execution.executionId === selectedId);
  const run = detail?.execution;

  return <div className="history-page">
    <header className="history-header"><div><h1>Run history</h1>
      <p>Inspect a saved execution or start a new attempt with current approval.</p></div>
      <button type="button" onClick={() => setRefresh((value) => value + 1)}>Refresh</button></header>
    <SavedExecutionFeedback />
    {error ? <p role="alert">{error}</p> : null}
    {page?.legacyReviewCount ? <p role="status">{page.legacyReviewCount} legacy entries or sources need review. Original data is preserved; their authority is unverified.</p> : null}
    <div className="history-columns">
      <section aria-label="Recent runs">
        {!page && !error ? <p>Loading history…</p> : null}
        {page?.executions.length === 0 ? <p>No runs yet. Validate a draft, save it, and choose Run live in the editor.</p> : null}
        <ul className="history-list">{page?.executions.map((execution) => <li key={execution.instanceId}>
          <button type="button" aria-pressed={selectedId === execution.instanceId} onClick={() => select(execution.instanceId)}>
            <strong>{execution.status}{execution.needsReview ? " · needs review" : ""}</strong>
            <span>{execution.startedAt || "Time unverified"}</span><code>{execution.instanceId}</code>
          </button></li>)}</ul>
        <nav aria-label="History pages" className="history-actions">
          <button type="button" disabled={previous.length === 0} onClick={() => {
            setCursor(previous.at(-1)); setPrevious((items) => items.slice(0, -1));
          }}>Newer runs</button>
          <button type="button" disabled={!page?.nextCursor} onClick={() => {
            setPrevious((items) => [...items, cursor]); setCursor(page?.nextCursor);
          }}>Older runs</button>
        </nav>
      </section>
      <section aria-label="Run detail" className="history-detail">
        {!selectedId ? <p>Select a run to inspect its timeline.</p> : !run ? <p>{error ? "Run detail is unavailable." : "Loading run…"}</p> : <>
          <h2>Execution detail</h2>
          <dl><dt>Execution</dt><dd><code>{run.instanceId}</code></dd>
            <dt>Saved subject</dt><dd>{run.workflowId}</dd>
            <dt>Status</dt><dd>{run.status}</dd>
            <dt>Started</dt><dd>{run.startedAt || "Unverified"}</dd>
            <dt>Finished</dt><dd>{run.finishedAt ?? "No terminal result recorded"}</dd>
            <dt>Revision</dt><dd><code>{run.revisionHash ?? "Legacy revision unverified"}</code></dd>
          </dl>
          {run.errorMessage ? <p role="status">{run.errorMessage}</p> : null}
          {run.needsReview ? <p>Ownership or terminal evidence is unverified. This record cannot be retried directly.</p> : null}
          {run.status === "interrupted" ? <p>The previous execution owner ended or its page reloaded. Native authority was not restored. Retry starts a new execution.</p> : null}
          <div className="history-actions">
            <button type="button" disabled={!selectedActive || cancelBusy} onClick={() => { void cancel(); }}>Cancel this run</button>
            <button type="button" disabled={run.status === "running" || run.needsReview || !run.buttonId || snapshot.busyButtonIds.includes(run.buttonId)}
              onClick={(event) => { void coordinator.retry(run.instanceId, run.timeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS, event.currentTarget); }}>Retry with current approval</button>
            <Link to={`/workflows?workflowId=${encodeURIComponent(run.workflowId)}`}>Open editor</Link>
          </div>
          {cancelStatus ? <p role="status">{cancelStatus}</p> : null}
          <h3>Timeline</h3>
          {run.timelineIncomplete ? <p role="status">Some timeline events could not be saved. Use the execution status above; missing events cannot be reconstructed.</p> : null}
          <p>Metadata only. The execution record above is authoritative; an empty or incomplete timeline is not proof of success.</p>
          <ol className="history-timeline">{detail?.timeline.map((entry) => <li key={entry.id}>
            <time>{entry.timestamp || "Time unverified"}</time> <strong>{entry.code.replaceAll("_", " ")}</strong>
            {typeof entry.metadata.op === "string" ? <span> · {entry.metadata.op}</span> : null}
            {typeof entry.metadata.errorCode === "string" ? <code> {entry.metadata.errorCode}</code> : null}
          </li>)}</ol>
          <div className="history-actions">
            <button type="button" disabled={!detailCursor} onClick={() => setDetailCursor(undefined)}>First events</button>
            <button type="button" disabled={!detail?.nextCursor} onClick={() => setDetailCursor(detail?.nextCursor)}>More events</button>
          </div>
        </>}
      </section>
    </div>
  </div>;
}
