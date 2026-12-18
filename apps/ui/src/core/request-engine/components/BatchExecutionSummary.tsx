import { X } from "lucide-react";
import type { BatchExecutionProgress } from "../stores/responseStore";
import { Tip } from "@/core/components/ui/Tip";

export interface BatchExecutionSummaryProps {
  /** Current per-tab batch execution progress counters. */
  progress: BatchExecutionProgress;
  /** Optional callback to dismiss the summary banner once the batch run has finished. */
  onDismiss?: () => void;
}

/**
 * Compact progress and outcome summary banner rendered in the response panel
 * during and after sequential "Run All" execution.
 */
export function BatchExecutionSummary({ progress, onDismiss }: BatchExecutionSummaryProps) {
  const { total, executed, succeeded, failed, pending, isRunning } = progress;
  if (total <= 0) return null;

  const progressPct = Math.min(100, Math.round((executed / total) * 100));
  const successPct = Math.min(100, (succeeded / total) * 100);
  const failedPct = Math.min(100 - successPct, (failed / total) * 100);

  const statusColor = isRunning
    ? "var(--warning, #facc15)"
    : failed > 0
      ? "var(--error, #f87171)"
      : pending > 0
        ? "var(--warning, #facc15)"
        : "var(--success, #4ade80)";

  return (
    <div
      className="border-b border-border bg-bg px-3 py-2 flex-shrink-0 font-mono text-xs"
      data-testid="batch-execution-summary"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`size-2 rounded-full flex-shrink-0 ${isRunning ? "animate-pulse" : ""}`}
            style={{ backgroundColor: statusColor }}
          />
          <span className="font-semibold text-text truncate">
            {executed} / {total} Requests Executed
          </span>
          <span className="text-[11px] text-comment flex-shrink-0">
            {isRunning ? "Running" : pending > 0 ? "Stopped" : "Completed"}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className="font-semibold text-text">{progressPct}%</span>
          {!isRunning && onDismiss && (
            <Tip label="Dismiss summary" side="bottom">
              <button
                type="button"
                aria-label="Dismiss execution summary"
                className="p-0.5 text-comment hover:text-text transition-colors rounded"
                onClick={onDismiss}
              >
                <X size={12} />
              </button>
            </Tip>
          )}
        </div>
      </div>

      {/* Progress bar showing succeeded (green) and failed (red) proportions */}
      <div
        className="h-1.5 w-full rounded-full bg-active overflow-hidden flex my-1.5"
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {successPct > 0 && (
          <div
            className="h-full transition-all duration-150"
            style={{ width: `${successPct}%`, backgroundColor: "var(--success, #4ade80)" }}
          />
        )}
        {failedPct > 0 && (
          <div
            className="h-full transition-all duration-150"
            style={{ width: `${failedPct}%`, backgroundColor: "var(--error, #f87171)" }}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-comment">
        <span>
          Total: <strong className="text-text">{total}</strong>
        </span>
        <span>
          Executed: <strong className="text-text">{executed}</strong>
        </span>
        <span>
          Successful:{" "}
          <strong style={{ color: "var(--success, #4ade80)" }}>{succeeded}</strong>
        </span>
        <span>
          Failed:{" "}
          <strong style={{ color: failed > 0 ? "var(--error, #f87171)" : undefined }} className={failed === 0 ? "text-text" : undefined}>
            {failed}
          </strong>
        </span>
        <span>
          Pending: <strong className="text-text">{pending}</strong>
        </span>
      </div>
    </div>
  );
}
