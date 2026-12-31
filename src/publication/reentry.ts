/** Registry writes share one refusal window across all rows in a host root. */
import type { Context } from '../host/types.js'
import { rootOf } from '../host/service.js'
import { unwrapListenerFailure, withoutToolChange, withToolChange } from './changes.js'

const REFUSAL = 'session append cannot reenter while another append is being published'
const delays = [25, 100, 400, 1000] as const
// Cordis FiberState.UNLOADING rejects effects even while uid is retained for restart.
const UNLOADING: Context['fiber']['state'] = 5
/**
 * Whether one host error, or every member of an aggregate that wraps it, is the
 * refusal rather than a permanent failure.
 *
 * Cordis 4.2.0-alpha.1 let a throwing `tools/change` listener's own error escape
 * `emit()`. Later Cordis collects every listener failure and rethrows one
 * {@link AggregateError} named after the event, keeping the originals in
 * `.errors`; its message names the event, never the refusal. Reading only
 * `message` therefore turned a deferred publication into a permanent one — the
 * deferred write was rejected and `finish()` reported
 * `AggregateError('Publication lifecycle cleanup failed')` (#1084 shape).
 * An aggregate that also carries a different failure is not a refusal: retrying
 * would hide that error, so those propagate unchanged.
 * @param error - one thrown value from a `tools/change` dispatch.
 * @returns whether the host refused the write for re-entry only.
 */
function refusalOnly(error: unknown): boolean {
  if (error instanceof AggregateError && error.errors.length) return error.errors.every(refusalOnly)
  return publicationError(error).includes(REFUSAL)
}
/**
 * Whether a publication owner can still apply effects.
 *
 * A restart keeps the fiber identity but enters Cordis UNLOADING, which refuses
 * new effects: the same liveness rule must gate every registration attempt and
 * every cached controller entry, or a cancelled lease is mistaken for a shadow.
 * @param ctx - the owner context of a planned registration.
 * @returns whether the fiber can still accept effects.
 */
export function publicationOwnerLive(ctx: Context): boolean {
  return ctx.fiber.uid !== null && ctx.fiber.state !== UNLOADING
}
export function publicationError(error: unknown): string {
  try {
    if (error !== null && typeof error === 'object' && 'message' in error) return String(error.message)
    return String(error)
  } catch { return '<unprintable publication error>' }
}
export function appendReentry(error: unknown): boolean { return refusalOnly(error) }

/** Admission outcome. Later withdrawal leaves the original readiness verdict intact. */
export type PublicationLeaseState = 'pending' | 'settled' | 'cancelled' | 'failed'

interface Work {
  wanted: boolean
  active(): boolean
  apply(): () => void
  undo?: () => void
  running?: boolean
  state: PublicationLeaseState
  reason?: unknown
  ready: Promise<void>
  resolve(): void
  reject(error: unknown): void
}
interface Queue { retain(ctx: Context): void; submit(work: Work, immediate: boolean): void; pending: Set<Work> }
const queues = new WeakMap<object, Queue>()
const registrations = new WeakMap<() => void, Work>()
function rejectAdmission(work: Work, state: 'cancelled' | 'failed', error: unknown): void {
  if (work.state !== 'pending') return
  work.state = state
  work.reason = error
  work.reject(error)
}
const cancel = (work: Work, reason: string): void => {
  work.wanted = false
  rejectAdmission(work, 'cancelled', new Error(reason))
}
function inactiveEffect(error: unknown): boolean {
  try { return error !== null && typeof error === 'object' && 'code' in error && error.code === 'INACTIVE_EFFECT' }
  catch { return false }
}

function queueFor(ctx: Context): Queue {
  const root = rootOf(ctx)
  const existing = queues.get(root)
  if (existing) { existing.retain(ctx); return existing }
  const pending = new Set<Work>()
  let timer: NodeJS.Timeout | undefined
  let busy = false, stopped = false, rootOwned = false, level = 0, refusals = 0, reported = 0, warnings = 0, lastWarning = -Infinity
  const owners = new Set<Context['fiber']>()
  const warn = (message: string): void => { root.logger.warn(message) }
  const arm = (): void => {
    if (timer || !pending.size) return
    // Pending publication work is an owed write, not background housekeeping:
    // a caller can be awaiting its settlement (and an ancestor step already holds
    // the definition it will rotate). An unref'd retry timer therefore let a
    // process whose only outstanding work was this retry report an unsettled
    // top-level await and exit 13 before the registration could land (#1098).
    timer = setTimeout(() => { timer = undefined; flush() }, delays[Math.min(level++, delays.length - 1)])
  }
  const flush = (propagate?: Work): void => {
    if (busy || timer) return
    busy = true
    try {
      // Leave a refusing operation at the front. A later replacement must not
      // race its owed withdrawal and hit the host's same-layer duplicate check.
      for (const work of pending) {
        if (stopped && work.wanted) cancel(work, 'Publication root disposed')
        work.running = true
        try {
          if (work.wanted && !work.undo) {
            if (!work.active()) cancel(work, 'Publication owner inactive before registration')
            else {
              work.undo = work.apply()
              if (!work.active()) cancel(work, 'Publication owner inactive during registration')
              else if (work.wanted) { work.state = 'settled'; work.resolve() }
              else cancel(work, 'Publication cancelled during registration')
            }
          }
          if (!work.wanted && work.undo) {
            work.undo()
            work.undo = undefined
            // A settled registration whose owner unloaded is no longer installed.
            // Keeping the earlier 'settled' verdict would let a controller cache it
            // across a Cordis restart as a live shadow, mask or layer.
            if (work.state === 'settled') {
              work.state = 'cancelled'
              work.reason = new Error('Publication registration was withdrawn by its owner')
            }
          }
          pending.delete(work)
        } catch (thrown) {
          // The host's own `register`/`restrict`/`include` emits `tools/change`, and
          // a later Cordis reports every listener failure as one event-named
          // AggregateError. Classify and rethrow the failure its author raised: the
          // refusal message drives the retry, and a caller awaiting this registration
          // must see the original error identity, not the bus wrapper.
          const error = unwrapListenerFailure(thrown)
          if (!work.active() && !work.undo && inactiveEffect(error)) {
            cancel(work, 'Publication owner inactive during registration')
            pending.delete(work)
            continue
          }
          if (appendReentry(error)) {
            pending.add(work)
            ++refusals
            const now = performance.now()
            if (now - lastWarning >= 1000) {
              warn(`dsh-ops: registry publication deferred: ${REFUSAL}; ${refusals - reported - 1} earlier refusal(s) suppressed`)
              lastWarning = now; reported = refusals; ++warnings
            }
            arm()
            return
          }
          pending.delete(work)
          rejectAdmission(work, 'failed', error)
          // Configuration/readiness errors never enter the refusal retry loop.
          if (work === propagate) throw error
          warn(`dsh-ops: deferred registry publication failed: ${publicationError(error)}`)
        } finally { work.running = false }
      }
      if (!pending.size) {
        if (refusals) warn(`dsh-ops: registry publication recovered after ${refusals} refusal(s) (${refusals - warnings} suppressed)`)
        level = 0; refusals = 0; reported = 0; warnings = 0; lastWarning = -Infinity
        if (stopped && queues.get(root) === queue) queues.delete(root)
      }
    } finally { busy = false; if (pending.size && !timer) arm() }
  }
  const queue: Queue = { pending, retain(owner) {
    if (rootOwned || owners.has(owner.fiber)) return
    owners.add(owner.fiber)
    try {
      owner.effect(() => () => {
        owners.delete(owner.fiber)
        if (!rootOwned && !owners.size) teardown()
      }, 'dsh-ops: registry refusal queue')
      // A new live fallback owner inherits the same queue and its owed withdrawals.
      if (publicationOwnerLive(owner)) stopped = false
    } catch (error) { owners.delete(owner.fiber); throw error }
  }, submit(work, immediate) {
    if (stopped && work.wanted) cancel(work, 'Publication root disposed')
    if (!work.wanted && !work.undo && !work.running) {
      pending.delete(work)
      cancel(work, 'Publication cancelled before registration')
    }
    else pending.add(work)
    if (!pending.size && timer) { clearTimeout(timer); timer = undefined; level = 0 }
    if (immediate) flush(work)
    else flush()
  } }
  queues.set(root, queue)
  const teardown = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = undefined
    for (const work of pending) {
      cancel(work, 'Publication root disposed')
      if (!work.undo && !work.running) pending.delete(work)
    }
    // Stopping publication must not discard exact undo operations owed to the registry.
    if (!pending.size && queues.get(root) === queue) queues.delete(root)
    flush()
  }
  // The queue belongs to the root, but dsh-tui's root-capability guard refuses
  // `root.effect` from a plugin activation, which the native-tools row is. The
  // caller's own lifetime hook keeps the queue teardown reachable there.
  try {
    try { root.effect(() => teardown, 'dsh-ops: registry refusal queue'); rootOwned = true }
    catch { queue.retain(ctx) }
  } catch (error) { teardown(); throw error }
  return queue
}

/**
 * Retain the exact scoped registry action and undo. Only a host append refusal
 * is deferred; ordinary errors remain synchronous for lifecycle rollback.
 * A queued registration is not visible/admitted until the host accepts it.
 * Disposed owners return a tracked cancelled lease; readiness never reports success.
 * Cancel before disposing a row so pending work can never revive its context.
 *
 * `scope` is the layer the write lands in. It is attributed here rather than around
 * the call because the shared queue may run the write, or its undo, after the
 * caller's own `withToolChange` window has closed, or inside another owner's window.
 * @param ctx - the owner context of the registration.
 * @param apply - performs the registry write and returns its undo.
 * @param scope - the scope whose view changes; omit it for a write every scope may see.
 * @returns the disposer of this registration.
 */
export function publicationRegistration(ctx: Context, apply: () => (() => void), scope?: object): () => void {
  const attributed = <T>(action: () => T): T => scope === undefined
    ? withoutToolChange(action)
    : withoutToolChange(() => withToolChange([scope], action))
  const attributedApply = (): (() => void) => {
    const undo = attributed(apply)
    return () => attributed(undo)
  }
  let resolve!: () => void, reject!: (error: unknown) => void
  const ready = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  // Synchronous grant changes cannot await publication. Lifecycle callers can
  // still await this original promise and roll back a later permanent failure.
  void ready.catch(() => {})
  const work: Work = { wanted: true, state: 'pending', active: () => publicationOwnerLive(ctx), apply: attributedApply, ready, resolve, reject }
  let lifetime: (() => void) | undefined
  const dispose = () => { lifetime?.() }
  registrations.set(dispose, work)
  if (!work.active()) { cancel(work, 'Publication owner inactive before registration'); return dispose }
  let queue: Queue
  try {
    queue = queueFor(ctx)
    lifetime = ctx.effect(() => () => { work.wanted = false; queue.submit(work, true) }, 'dsh-ops: registry publication lease')
  } catch (error) {
    if (!work.active() && inactiveEffect(error)) {
      cancel(work, 'Publication owner inactive before registration')
      return dispose
    }
    rejectAdmission(work, 'failed', error)
    throw error
  }
  try { queue.submit(work, true) } catch (error) { dispose(); throw error }
  return dispose
}

/**
 * Verdict of one tracked registration handle.
 *
 * Cancellation and failure both look like "not pending" to a boolean, but only
 * `settled` means the host accepted the registration: a cancelled or failed lease
 * never became visible, so a controller must not cache it as a live entity.
 * @param dispose - the handle returned by {@link publicationRegistration}.
 * @returns pending before admission, otherwise the recorded outcome.
 */
export function publicationLeaseState(dispose: () => void): PublicationLeaseState {
  return registrations.get(dispose)?.state ?? 'failed'
}

/**
 * Why a cancelled or failed lease never became live.
 * @param dispose - the handle returned by {@link publicationRegistration}.
 * @returns the recorded rejection error, or a diagnostic for a missing handle.
 */
export function publicationLeaseError(dispose: () => void): unknown {
  const work = registrations.get(dispose)
  if (work === undefined) return new Error('Publication lease is not tracked')
  return work.state === 'failed' || work.state === 'cancelled' ? work.reason : new Error('Publication lease has no recorded rejection')
}

/**
 * Immediate verification must wait for an owed registry write to settle.
 *
 * Only a still-pending registration is reported. Cancelled and failed leases are
 * not pending either, so callers that must distinguish them use
 * {@link publicationLeaseState} rather than treating `false` as "landed".
 * @param dispose - the handle returned by {@link publicationRegistration}.
 * @returns whether the host has not yet accepted this registration.
 */
export function publicationPending(dispose: () => void): boolean {
  return publicationLeaseState(dispose) === 'pending'
}

export function publicationReady(dispose: () => void): Promise<void> {
  return registrations.get(dispose)?.ready ?? Promise.resolve()
}
