/**
 * Final-spec Section 33 RingCentral source metrics.
 *
 * These are process-local counters/samples in the same shape the Granot
 * lifecycle metrics helpers already use. Operational Events remain the durable
 * operational record; Unit 30 owns aggregation, the health projection, and
 * alerting. This module only guarantees the exact metric names, a closed label
 * set, and that no caller, payload, credential, or provider content can enter
 * a label.
 *
 *   ringcentral_call_log_runtime_ms
 *   ringcentral_call_log_lease_contention_total
 */

const callLogRuntimeMs: number[] = [];
let callLogLeaseContentionTotal = 0;

export function recordRingCentralCallLogRuntimeMs(durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return;
  }
  callLogRuntimeMs.push(Math.floor(durationMs));
}

export function incrementRingCentralCallLogLeaseContentionTotal(): void {
  callLogLeaseContentionTotal += 1;
}

export function getRingCentralCallLogRuntimeMsSamples(): readonly number[] {
  return callLogRuntimeMs;
}

export function resetRingCentralMetrics(): void {
  callLogRuntimeMs.length = 0;
  callLogLeaseContentionTotal = 0;
}
