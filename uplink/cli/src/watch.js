// The RTDB ring listener (CONTRACT §7, proven S8). Trades the seat key for a custom token (mintRtdbToken), signs in with
// the Firebase JS SDK (so token refresh and reconnects are handled), watches /rings/{seatId}, resolves on the first ring
// newer than `since`, and writes /presence/{seatId}. Emulators: FIREBASE_AUTH_EMULATOR_HOST / FIREBASE_DATABASE_EMULATOR_HOST.
// §52.7 (v0.15.0): the watch runs as this Claude session's identity (mintRtdbToken's answer names it). It keeps each ring's `gs`: a
// named identity's watch wakes only for its own `gs`, a default watch for a ring with no `gs` or its seat's default id. A ring for
// another identity is never taken (it stays in the inbox for that identity's next start). While it waits it sends groundSession
// { op: 'touch' } every TOUCH_EVERY_MS, so a waiting session stays active; a failed touch never ends the watch. Against Mission
// Control 0.14.0 (no `session` in the answer) every ring wakes it, as before.
// V180 (t-0482): the listener starts at the mark, by key: Mission Control (the only writer of /rings) keys each ring newId('ring'),
// `ring-<ms base36, 9 digits>-…`, so ordering by key is ordering by time, with no index, and any number of other identities' rings
// never hides this one's (no last-N window). A touch whose answer names another identity (a take-over elsewhere, a retire) re-arms the
// watch as that identity, from its own mark.
import { readConfig } from './store.js';
import { seatClient } from './mc.js';
import { OrbitError } from './errors.js';
import { UPLINK_VERSION } from './version.js';

const DEFAULT_NS = 'airportels-orbit-default-rtdb';
/** How long leaving waits for the `idle` presence write before the process exits anyway. */
export const PRESENCE_WRITE_MS = 1500;
/** §52.7: a waiting watch touches its session this often (design 8.12.8), well inside ACTIVE_MS (15 minutes). */
export const TOUCH_EVERY_MS = 5 * 60 * 1000;

/**
 * The identity a watch runs as, from mintRtdbToken's `session` (Mission Control 0.15.0), or null (0.14.0: no identities, every ring).
 * → { id, name, isDefault, defaultId }
 */
export function watchIdentity(session, seatId) {
  if (!session || typeof session.id !== 'string') return null;
  return { id: session.id, name: session.isDefault ? null : (session.name ?? null), isDefault: Boolean(session.isDefault), defaultId: `gs-${seatId}` };
}

/** §52.5, §52.7: is a ring with this `gs` this watch's? A named identity's own `gs` only; the default, no `gs` or the default's id. */
export function ringIsMine(gs, ident) {
  if (!ident) return true;
  const g = typeof gs === 'string' && gs ? gs : null;
  return ident.isDefault ? g === null || g === ident.defaultId : g === ident.id;
}

/** V180: the first ring key at or after `ms` (newId's shape: `ring-` and the time in base36, 9 digits). */
export const ringKeyAt = (ms) => `ring-${Math.max(0, Math.floor(Number(ms) || 0)).toString(36).padStart(9, '0')}`;

/**
 * §52.7: touch the session every `everyMs` while the watch waits; a failed touch is ignored (never ends the watch). → stop().
 * `timers` is for the fake-timer test.
 */
export function startTouches(touch, { everyMs = TOUCH_EVERY_MS, timers = globalThis } = {}) {
  const t = timers.setInterval(() => { Promise.resolve().then(touch).catch(() => {}); }, everyMs);
  t?.unref?.();
  return () => timers.clearInterval(t);
}

export function firebaseConfig(config = readConfig()) {
  const fb = { ...(config.firebase ?? {}) };
  const authEmu = process.env.FIREBASE_AUTH_EMULATOR_HOST || config.emulators?.auth || null;
  const dbEmu = process.env.FIREBASE_DATABASE_EMULATOR_HOST || config.emulators?.database || null;
  fb.projectId ||= process.env.GCLOUD_PROJECT || 'airportels-orbit';
  if (dbEmu) {
    const ns = process.env.ORBIT_RTDB_NS || config.emulators?.databaseNs || `${fb.projectId}-default-rtdb`;
    fb.databaseURL = `http://${dbEmu}?ns=${ns}`;
    fb.apiKey ||= 'emulator';
  }
  if (authEmu) fb.apiKey ||= 'emulator';
  if (!fb.apiKey || !fb.databaseURL) {
    throw new OrbitError('no Firebase web config', { code: 'no_firebase_config', hint: 'put "firebase": { apiKey, authDomain, projectId, databaseURL } in $ORBIT_HOME/config.json (see config.example.json)' });
  }
  fb.authDomain ||= `${fb.projectId}.firebaseapp.com`;
  return { fb, authEmu, dbEmu };
}

/** The signals that stop a watch, with their exit codes (128 + the signal number). §37 W25: win32 adds SIGHUP and SIGBREAK. */
export function stopSignals(platform = process.platform) {
  return [['SIGINT', 130], ['SIGTERM', 143], ...(platform === 'win32' ? [['SIGHUP', 129], ['SIGBREAK', 149]] : [])];
}

export function ringTime(v) {
  if (v == null) return NaN;
  if (typeof v === 'number') return v;
  const n = Date.parse(v);
  return Number.isNaN(n) ? Number(v) : n;
}

/**
 * Resolves with { id, at, reason, ref, from, gs, identity } on the first ring for this watch's identity newer than `sinceMs` (a number,
 * or a function of the identity: §52.7's per-identity mark). Rejects on auth/listen errors, or with code 'timeout' after timeoutMs (when
 * given). `onArmed(identity)` runs once the listener is attached.
 */
export async function watchForRing({ seat, config = readConfig(), sinceMs, timeoutMs = 0, onArmed = () => {}, onStatus = () => {} }) {
  const { fb, authEmu, dbEmu } = firebaseConfig(config);
  const mc = seatClient(seat);
  // MC's seat call for the RTDB credential (MC README, "Seats' RTDB credential"): {} → { uid, token, expiresAt }
  const minted = await mc.call('mintRtdbToken', {});
  const customToken = minted?.token ?? minted?.customToken;
  if (!customToken) throw new OrbitError('mintRtdbToken returned no token', { code: 'no_rtdb_token' });
  let identity = watchIdentity(minted.session, seat.seatId); // §52.7
  const sinceOf = (ident) => (typeof sinceMs === 'function' ? sinceMs(ident) : sinceMs);
  let since = sinceOf(identity);

  const [{ initializeApp, deleteApp }, auth, dbm] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/database')]);
  const app = initializeApp(fb, `orbit-watch-${process.pid}`);
  const a = auth.getAuth(app);
  const db = dbm.getDatabase(app);
  if (authEmu) auth.connectAuthEmulator(a, `http://${authEmu}`, { disableWarnings: true });
  if (dbEmu) { const [h, p] = dbEmu.split(':'); dbm.connectDatabaseEmulator(db, h, Number(p || 80)); }
  try {
    await auth.signInWithCustomToken(a, customToken);
  } catch (e) {
    await deleteApp(app).catch(() => {});
    throw new OrbitError(`RTDB sign-in failed: ${e.code ?? e.message}`, { code: 'rtdb_auth' });
  }

  const presenceRef = dbm.ref(db, `presence/${seat.seatId}`);
  dbm.set(presenceRef, { state: 'watching', at: new Date().toISOString(), uplinkVersion: UPLINK_VERSION }).catch(() => {});
  dbm.onDisconnect(presenceRef).set({ state: 'offline', at: dbm.serverTimestamp() }).catch(() => {});
  dbm.onValue(dbm.ref(db, '.info/connected'), (s) => onStatus(s.val() ? 'connected' : 'disconnected'));

  return new Promise((resolve, reject) => {
    let done = false;
    // Leaving: presence goes `idle` and stays so. The caller exits the process right after, so the write is awaited (capped, a
    // dead connection must not hold the exit), and the onDisconnect `offline` is cancelled first: otherwise the socket closing
    // on exit would overwrite `idle` at once.
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stopTouches();
      const leave = (async () => {
        await dbm.onDisconnect(presenceRef).cancel().catch(() => {});
        await dbm.set(presenceRef, { state: 'idle', at: new Date().toISOString(), uplinkVersion: UPLINK_VERSION }).catch(() => {});
      })();
      Promise.race([leave, new Promise((r) => setTimeout(r, PRESENCE_WRITE_MS))]).then(() => {
        deleteApp(app).catch(() => {});
        fn(v);
      });
    };
    // §52.7: 0.15.0 only. ORBIT_TEST_TOUCH_MS (tests only, TESTING.md) shortens the interval so a test sees a real watch touch
    const every = Number(process.env.ORBIT_TEST_TOUCH_MS) > 0 ? Number(process.env.ORBIT_TEST_TOUCH_MS) : TOUCH_EVERY_MS;
    // V180: a touch answered with another identity re-arms the listener as that one, from its own mark
    const touch = async () => {
      const r = await mc.call('groundSession', { op: 'touch' });
      const next = watchIdentity(r?.session, seat.seatId);
      if (!done && next && next.id !== identity.id) { identity = next; since = sinceOf(identity); listen(); onStatus(`re-armed as ${identity.isDefault ? 'default' : identity.name}`); }
    };
    const stopTouches = identity ? startTouches(touch, { everyMs: every }) : () => {};
    const timer = timeoutMs > 0 ? setTimeout(() => finish(reject, new OrbitError(`no ring within ${Math.round(timeoutMs / 1000)} s`, { code: 'timeout', exitCode: 4 })), timeoutMs) : null;
    // a stopped background command: leave presence idle, then exit 130/143 so the session sees it was interrupted. §37 W25: on win32
    // also SIGHUP (129: the console window closed) and SIGBREAK (149: Ctrl+Break), 128 plus the signal number. When Claude Code stops
    // a watch on Windows it is killed outright: no idle write (presence goes offline through onDisconnect), no exit 143.
    for (const [sig, code] of stopSignals()) {
      process.once(sig, () => finish(reject, new OrbitError(`watch stopped (${sig})`, { code: 'stopped', exitCode: code })));
    }
    let unlisten = () => {};
    // V180: from the mark on, by key (time-ordered), never a last-N window; again on a re-arm, from the new identity's mark
    function listen() {
      unlisten();
      const q = dbm.query(dbm.ref(db, `rings/${seat.seatId}`), dbm.orderByKey(), dbm.startAt(ringKeyAt(since)));
      unlisten = dbm.onChildAdded(
        q,
        (snap) => {
          const v = snap.val() ?? {};
          const at = ringTime(v.at);
          if (!(at > since)) return; // older than our start (or malformed): already acted on, ignore
          if (!ringIsMine(v.gs, identity)) return; // §52.7: another identity's ring: never taken, this watch's mark never moves
          finish(resolve, { id: snap.key, at: v.at, reason: v.reason, ref: v.ref, from: v.from, ...(typeof v.gs === 'string' && { gs: v.gs }), identity });
        },
        (err) => finish(reject, new OrbitError(`listen error: ${err.message}`, { code: 'listen', exitCode: 3 })),
      );
    }
    listen();
    onArmed(identity, since);
  });
}
