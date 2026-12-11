import { useEffect, useSyncExternalStore } from 'react';
import useExecutionTarget from '../runtime/useExecutionTarget';
import {
  ensureSubmissionRecovery, getSubmissionRecoverySnapshot, reconcileSubmissions, subscribeSubmissionRecovery,
} from './submissionRecovery';

const RECHECK_DELAYS_MS = [0, 5000, 15000, 30000, 60000];

function pause(ms, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
    signal.addEventListener('abort', done, { once: true });
  });
}

export default function useSubmissionRecovery(userId, { initialize = false } = {}) {
  const connection = useExecutionTarget();
  const snapshot = useSyncExternalStore(subscribeSubmissionRecovery, getSubmissionRecoverySnapshot, getSubmissionRecoverySnapshot);
  useEffect(() => {
    if (!initialize || !userId || connection.blocked) return undefined;
    const controller = new AbortController();
    // A check that failed (the server was still starting) is tried again; it only
    // reads, so nothing is ever submitted twice.
    void (async () => {
      for (const delay of RECHECK_DELAYS_MS) {
        if (delay) await pause(delay, controller.signal);
        if (controller.signal.aborted) return;
        try {
          await ensureSubmissionRecovery({ userId, force: true, signal: controller.signal });
          if (controller.signal.aborted) return;
          await reconcileSubmissions({ signal: controller.signal });
          if (!getSubmissionRecoverySnapshot().records.some(record => record.state !== 'missing' && !record.confirmed)) return;
        } catch { /* Keep identifiers during an outage; mutation admission checks identity separately. */ }
      }
    })();
    return () => controller.abort();
  }, [initialize, userId, connection.identity, connection.epoch, connection.blocked]);
  const visible = Boolean(snapshot.scope && Number.isSafeInteger(userId) && snapshot.scope.userId === userId && snapshot.connectionIdentity === connection.identity);
  return { ...snapshot, ready: visible, records: visible ? snapshot.records : [], selection: visible ? snapshot.selection : null,
    error: visible ? snapshot.error : '', connection };
}
