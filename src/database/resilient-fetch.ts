/**
 * A `fetch` wrapper for the Supabase JS client that makes outbound calls to
 * Supabase resilient to two failure modes that a long-running Node process is
 * prone to and that a plain `fetch` handles badly:
 *
 *  1. A poisoned undici keep-alive connection pool. If a pooled socket to
 *     Supabase goes stale/half-open (a transient network blip, an idle
 *     connection reaped upstream), `fetch` can hang on that dead socket until
 *     the OS TCP timeout (~45s) before throwing `TypeError: fetch failed`.
 *     That is exactly the incident that pushed every recharge to manual review
 *     for ~10h: the auth guard's `findByTokenHash` query hung ~48s per request
 *     and returned 500 until the container was redeployed.
 *
 *  2. Sustained unreachability where only a fresh process recovers.
 *
 * This wrapper addresses (1) by giving every request a hard timeout (fail in
 * seconds, not ~45s) and by retrying *idempotent* requests on a fresh
 * connection, and feeds every outcome to `onOutcome` so the caller can drive a
 * watchdog for (2). Writes (POST/PATCH/DELETE/PUT) get the timeout but are NOT
 * retried, to avoid double-applying a mutation whose response was merely lost.
 */

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface ResilientFetchOptions {
  /** Per-attempt hard timeout in ms. A dead socket fails here instead of
   * hanging ~45s on the OS TCP timeout. */
  timeoutMs: number;
  /** Extra attempts for idempotent requests (total tries = maxRetries + 1). */
  maxRetries: number;
  /** Base backoff between retries in ms (multiplied by the attempt number). */
  retryBaseDelayMs: number;
  /**
   * Called once per request with the final outcome:
   *   ok            — a Response was received (any HTTP status, incl. 4xx/5xx).
   *   isNetworkError — the request failed at the network layer (connect/timeout),
   *                    NOT a caller-initiated abort. Drives the watchdog.
   */
  onOutcome?: (ok: boolean, isNetworkError: boolean) => void;
  /** Optional logger for retry diagnostics. */
  log?: (message: string) => void;
}

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

function methodOf(input: FetchInput, init: FetchInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof input === 'object' && input !== null && 'method' in input) {
    return (input as Request).method.toUpperCase();
  }
  return 'GET';
}

/** True when the thrown error is a network-layer failure (connection refused,
 * DNS, TLS, or our own timeout) rather than a caller-initiated abort. */
function isNetworkFailure(err: unknown, callerAborted: boolean): boolean {
  if (callerAborted) return false;
  if (err instanceof DOMException) {
    // Our timeout aborts with a TimeoutError; treat AbortError from our own
    // timeout controller the same way.
    return err.name === 'TimeoutError' || err.name === 'AbortError';
  }
  // undici surfaces connect/socket failures as `TypeError: fetch failed`.
  return err instanceof TypeError;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createResilientFetch(
  opts: ResilientFetchOptions,
): typeof fetch {
  const { timeoutMs, maxRetries, retryBaseDelayMs, onOutcome, log } = opts;

  return async function resilientFetch(input, init) {
    const method = methodOf(input, init);
    const idempotent = IDEMPOTENT_METHODS.has(method);
    const totalAttempts = idempotent ? maxRetries + 1 : 1;

    let lastError: unknown;
    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(
        () =>
          controller.abort(
            new DOMException(`Supabase fetch timed out after ${timeoutMs}ms`, 'TimeoutError'),
          ),
        timeoutMs,
      );
      // Honor a caller-supplied signal (e.g. supabase-js `.abortSignal()`)
      // alongside our timeout, so either can cancel the request.
      const signal = init?.signal
        ? AbortSignal.any([init.signal, controller.signal])
        : controller.signal;

      try {
        const response = await fetch(input, { ...init, signal });
        onOutcome?.(true, false);
        return response;
      } catch (err) {
        lastError = err;
        const callerAborted = init?.signal?.aborted ?? false;
        const networkError = isNetworkFailure(err, callerAborted);
        onOutcome?.(false, networkError);

        const canRetry =
          idempotent &&
          networkError &&
          !callerAborted &&
          attempt < totalAttempts;
        if (!canRetry) break;

        log?.(
          `Supabase ${method} failed (attempt ${attempt}/${totalAttempts}): ${errorMessage(
            err,
          )} — retrying on a fresh connection`,
        );
        await delay(retryBaseDelayMs * attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  };
}
