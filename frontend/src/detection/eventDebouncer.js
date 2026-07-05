// Suppresses noisy per-frame classifications: only emits an event once the classified
// state has been stable for minDurationMs, and only once per stable stretch.

// Design choice (documented per PLAN.md Module 4): the very first frame is never
// emitted immediately. It starts the stability timer like any other state change, so
// there is no special-casing — uniform behavior for "first frame" and "state changed".
export function createEventDebouncer({ minDurationMs }) {
  let candidateState = null;
  let candidateStartedAtMs = null;
  let lastEmittedEventType = null;

  function process(classificationResult, nowMs) {
    if (candidateState === null || classificationResult.event_type !== candidateState.event_type) {
      candidateState = classificationResult;
      candidateStartedAtMs = nowMs;
      return null;
    }

    let elapsedMs = nowMs - candidateStartedAtMs;
    if (elapsedMs < 0) {
      // Non-monotonic timestamp (shouldn't happen in a browser) — reset the timer
      // rather than emit off a negative duration.
      candidateStartedAtMs = nowMs;
      elapsedMs = 0;
    }

    if (elapsedMs < minDurationMs) {
      return null;
    }

    if (lastEmittedEventType === candidateState.event_type) {
      // Already emitted for this stable stretch — don't repeat until it changes again.
      return null;
    }

    lastEmittedEventType = candidateState.event_type;
    return {
      event_type: candidateState.event_type,
      confidence: candidateState.confidence,
      timestamp: nowMs,
    };
  }

  return { process };
}
