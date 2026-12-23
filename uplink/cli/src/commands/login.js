// orbit login [--handle <h>] [--port <n>] [--no-open] (D3)
// Browser flow: a loopback server serves a page in Orbit's look (§38 X17) with a "Continue with Google" button (signInWithPopup from the click, plus one
// automatic attempt on load; a blocked pop-up leaves the button, with the fix named); the page posts the ID + refresh token back,
// then the CLI stores person.json (0600) and calls registerPerson. The callback carries a per-login random `state` the page got
// from the loopback server: a callback without it (another page posting to localhost) is refused with 403.
// §34.3 (v0.13.0, V64): the picker isn't pinned to a domain (no `hd`; config.allowedDomain is gone): any Google account may sign in,
// and the invite is the gate. "Use another account" keeps prompt: select_account.
// Tests only (left out of the help): --emulator-user <local-part | address> uses the Auth emulator's fake Google sign-in, with no
// browser (an address outside airportels.asia for §34's refusals; ORBIT_TEST_UNVERIFIED_EMAIL=1 makes its email unverified). No
// email is stored.
// §32.1 line 12 (v0.12.0, V60) and §34.3: Orbit is invite only. On ANY refusal from registerPerson (not_invited, domain_not_allowed,
// email_not_verified, or anything else, the network included) the CLI says so in its own words (never the address), exits 1, and
// leaves person.json as it was before this sign-in: the earlier file unchanged, or no file.
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import { parseArgs } from '../args.js';
import { readConfig, writePerson, readPerson, readPersonRaw, restorePersonRaw, paths, fileMode } from '../store.js';
import { authEmulatorHost, identityToolkitBase, webApiKey, decodeJwt } from '../auth.js';
import { personClient } from '../mc.js';
import { OrbitError, McError, wordsOf } from '../errors.js';
import { cmdExe } from '../platform.js';

/** §32.1 line 12: what `orbit login` says when Orbit refuses an account with no invite (403 not_invited). Never the address. */
export const NOT_INVITED = 'Orbit is invite only: ask an admin to invite your Google account, then run orbit login again';
/** §34.3: the words for a sign-in from a domain Orbit doesn't take (403 domain_not_allowed from registerPerson). */
export const DOMAIN_NOT_ALLOWED = "This Google account can't join Orbit. Sign in with the account you were invited at";
/** §34.3: the words for a sign-in without a verified email (403 email_not_verified, registerPerson's alone). */
export const EMAIL_NOT_VERIFIED = "Your Google account's email isn't verified";
/** The words for each refusal registerPerson gives a sign-in (34.3), by code; `notInvited` is the caller's own (login's, setup's). */
export function refusalWords(code, { notInvited = NOT_INVITED } = {}) {
  return wordsOf({ not_invited: notInvited, domain_not_allowed: DOMAIN_NOT_ALLOWED, email_not_verified: EMAIL_NOT_VERIFIED }, code) ?? null;
}

const DEV_DOMAIN = 'airportels.asia'; // the Auth emulator's fake sign-in only
/** The Firebase JS SDK the page loads from gstatic: the same release as the `firebase` npm package (package-lock.json). */
export const FIREBASE_JS_VERSION = '13.4.0';

/** A fresh `state` for one login: 32 random bytes, base64url. */
export const newLoginState = () => randomBytes(32).toString('base64url');

/** null when the callback body is acceptable for `state`, else why not (the HTTP answer's text). Pure. */
export function checkCallback(body, state) {
  if (!body || typeof body !== 'object') return 'missing token';
  const got = typeof body.state === 'string' ? Buffer.from(body.state) : Buffer.alloc(0);
  const want = Buffer.from(String(state));
  if (got.length !== want.length || !timingSafeEqual(got, want)) return 'state mismatch';
  if (!body.idToken || !body.uid) return 'missing token';
  return null;
}

/**
 * The sign-in page's mechanism (see page() below for its look, §38 X17): a visible "Continue with Google" button whose click handler
 * calls signInWithPopup (a user gesture, so the browser allows the pop-up). The page also tries once on load; when that attempt is
 * blocked (auth/popup-blocked, the real-target failure of 11-18) or fails for any other reason, the status line says so in the
 * reader's language and the button retries. Never signInWithRedirect: the page is served by a one-shot loopback server and a
 * redirect round-trip loses it.
 */
/**
 * §38 X17 (0.13.2): the words of the sign-in page, EN and TH. The page picks one set by navigator.language (`th…` is Thai); the HTML
 * itself carries the English set, so a browser without JavaScript still reads a sentence. `{code}` and `{why}` are filled in.
 */
export const PAGE_WORDS = {
  en: {
    lang: 'en',
    title: 'Connect this computer to Orbit',
    sub: 'Sign in with the Google account you were invited with',
    button: 'Continue with Google',
    opening: 'Opening Google sign-in…',
    blocked: 'Your browser blocked the Google window. Allow pop-ups for this page, then press Continue with Google again',
    done: 'Signed in. Go back to Claude to finish. You can close this tab',
    failed: 'Sign-in didn\'t finish ({code}). Press Continue with Google to try again',
    refused: 'Orbit didn\'t accept the sign-in: {why}. Press Continue with Google to try again',
    foot: 'Orbit runs this page on your own computer, only for this sign-in.',
  },
  th: {
    lang: 'th',
    title: 'เชื่อมต่อคอมพิวเตอร์เครื่องนี้กับ Orbit',
    sub: 'ลงชื่อเข้าใช้ด้วยบัญชี Google ที่ได้รับคำเชิญ',
    button: 'ดำเนินการต่อด้วย Google',
    opening: 'กำลังเปิดหน้าลงชื่อเข้าใช้ Google…',
    blocked: 'เบราว์เซอร์บล็อกหน้าต่าง Google อนุญาตป๊อปอัปสำหรับหน้านี้ แล้วกด ดำเนินการต่อด้วย Google อีกครั้ง',
    done: 'ลงชื่อเข้าใช้แล้ว กลับไปที่ Claude เพื่อทำให้เสร็จ ปิดแท็บนี้ได้เลย',
    failed: 'ลงชื่อเข้าใช้ไม่สำเร็จ ({code}) กด ดำเนินการต่อด้วย Google เพื่อลองอีกครั้ง',
    refused: 'Orbit ไม่รับการลงชื่อเข้าใช้: {why} กด ดำเนินการต่อด้วย Google เพื่อลองอีกครั้ง',
    foot: 'Orbit เปิดหน้านี้บนคอมพิวเตอร์ของคุณเอง สำหรับการลงชื่อเข้าใช้ครั้งนี้เท่านั้น',
  },
};

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * The loopback sign-in page (§38 X17: Orbit's look, the mechanism unchanged). Inline CSS only, with the Console's default brand
 * (violet) colours, type scale and radius copied from console/src/styles/theme.css; light and dark by prefers-color-scheme; nothing
 * else is loaded (no stylesheet, font or image): the Firebase SDK from gstatic stays the only outside origin. The script is as
 * before: signInWithPopup on the click, one automatic attempt on load, prompt: select_account (no `hd`, §34.3), the per-login
 * `state` in the callback, and the emulator when `authEmu` is set.
 */
export function page({ fb, authEmu, state = '' }) {
  const cfg = JSON.stringify({ apiKey: fb.apiKey, authDomain: fb.authDomain, projectId: fb.projectId });
  const en = PAGE_WORDS.en;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Orbit · Connect this computer</title>
<style>
:root {
  --brand: oklch(0.566 0.147 289); --brand-hover: oklch(0.470 0.135 289); --brand-fg: oklch(1 0 0);
  --background: oklch(0.925 0.020 282); --card: oklch(0.982 0.006 282); --foreground: oklch(0.353 0.024 282);
  --muted-foreground: oklch(0.500 0.028 282); --border: oklch(0.880 0.024 282); --ring: oklch(0.566 0.147 289);
  --danger: oklch(0.524 0.129 22); --success: oklch(0.492 0.149 137);
  --radius-md: 12px; --radius-xl: 24px; --radius-full: 9999px;
  --font-sans: 'IBM Plex Sans Thai', -apple-system, 'Segoe UI', system-ui, sans-serif;
  --font-display: 'Mitr', 'IBM Plex Sans Thai', system-ui, sans-serif;
  --text-caption: 13px; --text-small: 14px; --text-body: 16px; --text-title: 24px;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --brand: oklch(0.660 0.143 289); --brand-hover: oklch(0.740 0.125 289); --brand-fg: oklch(0.228 0.043 282);
    --background: oklch(0.228 0.043 282); --card: oklch(0.302 0.039 282); --foreground: oklch(0.96 0.012 280);
    --muted-foreground: oklch(0.712 0.033 282); --border: color-mix(in oklch, oklch(0.390 0.115 289) 60%, transparent);
    --ring: oklch(0.740 0.125 289); --danger: oklch(0.684 0.136 22); --success: oklch(0.802 0.178 137);
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; background: var(--background); color: var(--foreground);
  font: var(--text-body)/1.65 var(--font-sans); -webkit-font-smoothing: antialiased; }
main { width: 100%; max-width: 440px; display: grid; gap: 20px; }
.mark { display: flex; align-items: center; justify-content: center; gap: 10px; font: 500 22px/1 var(--font-display); letter-spacing: .01em; }
.mark svg { width: 28px; height: 28px; color: var(--brand); }
.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-xl); padding: 32px 28px; display: grid; gap: 14px;
  text-align: center; box-shadow: 0 1px 2px rgb(0 0 0 / .04), 0 12px 32px -12px rgb(0 0 0 / .18); }
h1 { margin: 0; font: 500 var(--text-title)/1.3 var(--font-display); text-wrap: balance; }
.sub { margin: 0; color: var(--muted-foreground); font-size: var(--text-small); line-height: 1.55; text-wrap: pretty; }
button { margin-top: 8px; width: 100%; min-height: 48px; border: 0; border-radius: var(--radius-full); background: var(--brand); color: var(--brand-fg);
  font: 500 var(--text-body)/1 var(--font-sans); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 10px;
  transition: background-color .15s ease; }
button:hover:not(:disabled) { background: var(--brand-hover); }
button:focus-visible { outline: 2px solid var(--ring); outline-offset: 3px; }
button:disabled { opacity: .6; cursor: progress; }
button[hidden] { display: none; }
.status { margin: 0; min-height: 1.55em; font-size: var(--text-small); line-height: 1.55; color: var(--muted-foreground); text-wrap: pretty; }
.status[data-tone="error"] { color: var(--danger); }
.status[data-tone="done"] { color: var(--success); font-weight: 500; font-size: var(--text-body); }
.foot { margin: 0; text-align: center; color: var(--muted-foreground); font-size: var(--text-caption); }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
</style>
</head>
<body>
<main>
<div class="mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><ellipse cx="16" cy="16" rx="13" ry="7" transform="rotate(-24 16 16)" stroke="currentColor" stroke-width="2.4"/><circle cx="16" cy="16" r="4.5" fill="currentColor"/></svg><span>Orbit</span></div>
<section class="card" aria-labelledby="t">
<h1 id="t">${esc(en.title)}</h1>
<p class="sub" id="u">${esc(en.sub)}</p>
<button id="b" type="button">${esc(en.button)}</button>
<p class="status" id="s" role="status" aria-live="polite">${esc(en.opening)}</p>
</section>
<p class="foot" id="f">${esc(en.foot)}</p>
</main>
<script type="module">
import { initializeApp } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS_VERSION}/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS_VERSION}/firebase-auth.js";
const WORDS = ${JSON.stringify(PAGE_WORDS)};
const w = /^th\\b/i.test(navigator.language || "") ? WORDS.th : WORDS.en;
document.documentElement.lang = w.lang;
document.getElementById("t").textContent = w.title;
document.getElementById("u").textContent = w.sub;
document.getElementById("f").textContent = w.foot;
const s = document.getElementById("s");
const b = document.getElementById("b");
b.textContent = w.button;
const say = (text, tone) => { s.textContent = text; if (tone) s.dataset.tone = tone; else delete s.dataset.tone; };
const app = initializeApp(${cfg});
const auth = getAuth(app);
${authEmu ? `connectAuthEmulator(auth, "http://${authEmu}", { disableWarnings: true });` : ''}
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });
async function signIn() {
  b.disabled = true;
  say(w.opening);
  try {
    const cred = await signInWithPopup(auth, provider);
    const u = cred.user;
    const idToken = await u.getIdToken();
    const r = await fetch("/callback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ uid: u.uid, idToken, refreshToken: u.refreshToken, displayName: u.displayName ?? null, state: ${JSON.stringify(String(state))} }) });
    if (r.ok) { say(w.done, "done"); b.hidden = true; return; }
    say(w.refused.replace("{why}", await r.text()), "error");
  } catch (e) {
    const code = e.code ?? e.message;
    say(code === "auth/popup-blocked" ? w.blocked : w.failed.replace("{code}", code), "error");
  }
  b.disabled = false;
}
b.addEventListener("click", signIn);
signIn(); // the automatic attempt; a browser that blocks it leaves the button for the click
</script>
</body>
</html>`;
}

// §37 W6d: on win32 cmd.exe runs by its full path (ComSpec, else <SystemRoot>\System32\cmd.exe), never a bare `cmd` a working folder
// could supply. login.js keeps its own platform check (W2's exception).
function openBrowser(url) {
  const cmd = platform() === 'darwin' ? ['open', [url]] : platform() === 'win32' ? [cmdExe(), ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); return true; } catch { return false; }
}

export async function browserSignIn({ config, port, open, onUrl = () => {}, log = (line) => console.log(line) }) {
  const fb = config.firebase ?? {};
  webApiKey(config); // throws with the hint when missing
  const authEmu = authEmulatorHost(config);
  const state = newLoginState();
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(page({ fb, authEmu, state }));
        return;
      }
      if (req.method === 'POST' && req.url === '/callback') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
        const why = checkCallback(body, state);
        if (why) { res.writeHead(why === 'state mismatch' ? 403 : 400); res.end(why); return; }
        delete body.state;
        res.writeHead(200); res.end('ok');
        clearTimeout(timer);
        server.close();
        resolve(body);
        return;
      }
      res.writeHead(404); res.end();
    });
    const timer = setTimeout(() => { server.close(); reject(new OrbitError('no sign-in within 5 minutes', { code: 'login_timeout' })); }, 5 * 60_000);
    server.listen(port, '127.0.0.1', () => {
      // localhost, not 127.0.0.1: Firebase Auth authorises "localhost" by default for the popup flow
      const url = `http://localhost:${server.address().port}/`;
      log(`open this page to sign in with Google: ${url}`);
      onUrl(url);
      if (open) openBrowser(url);
    });
    server.on('error', (e) => { clearTimeout(timer); reject(new OrbitError(`loopback server failed: ${e.message}`)); });
  });
}

/**
 * The Auth emulator's fake Google sign-in (tests): no browser, uid "dev-<local-part>". A local part signs in at airportels.asia; an
 * address keeps its domain. ORBIT_TEST_UNVERIFIED_EMAIL=1 makes the email unverified. No `hd` claim (§34.3: nothing pins the domain).
 */
async function emulatorSignIn({ config, localPart }) {
  if (!authEmulatorHost(config)) throw new OrbitError('--emulator-user needs FIREBASE_AUTH_EMULATOR_HOST (the Auth emulator)', { exitCode: 2 });
  const given = String(localPart).toLowerCase();
  const lp = given.includes('@') ? given.slice(0, given.indexOf('@')) : given;
  const email = given.includes('@') ? given : `${lp}@${DEV_DOMAIN}`;
  const claims = { sub: `dev-${lp}`, email, email_verified: process.env.ORBIT_TEST_UNVERIFIED_EMAIL !== '1', name: lp };
  const res = await fetch(`${identityToolkitBase(config)}/accounts:signInWithIdp?key=${encodeURIComponent(config.firebase?.apiKey ?? 'emulator')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(JSON.stringify(claims))}&providerId=google.com`, requestUri: 'http://localhost', returnIdpCredential: true, returnSecureToken: true }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.idToken) throw new OrbitError(`emulator sign-in failed: ${j.error?.message ?? res.status}`, { code: 'login_failed' });
  return { uid: j.localId, idToken: j.idToken, refreshToken: j.refreshToken, displayName: j.displayName ?? lp, expiresIn: Number(j.expiresIn ?? 3600) };
}

/**
 * A fresh sign-in (the browser, or the Auth emulator's with `emulatorUser`), then registerPerson: → the person, written to
 * person.json (0600; never the email). On any refusal from registerPerson, person.json is put back as it was before the sign-in
 * (§32.1 line 12, §34.3) and an OrbitError carries the refusal's code and its words (`notInvited`: the caller's own for not_invited).
 */
export async function signInAndRegister({ config = readConfig(), emulatorUser = null, port = 0, open = true, handle = null, log, notInvited = NOT_INVITED } = {}) {
  const cred = emulatorUser ? await emulatorSignIn({ config, localPart: emulatorUser }) : await browserSignIn({ config, port, open, ...(log && { log }) });
  const payload = decodeJwt(cred.idToken);
  const expiresAt = new Date((payload.exp ? payload.exp * 1000 : Date.now() + (cred.expiresIn ?? 3600) * 1000)).toISOString();
  const before = readPersonRaw(); // put back as it was if Orbit refuses this sign-in
  const previous = readPerson() ?? {};
  const person = { uid: cred.uid, handle: previous.uid === cred.uid ? previous.handle ?? null : null, displayName: cred.displayName ?? null, stationIds: previous.uid === cred.uid ? previous.stationIds ?? [] : [], idToken: cred.idToken, refreshToken: cred.refreshToken, expiresAt, signedInAt: new Date().toISOString() };
  writePerson(person);
  let reg;
  try {
    reg = await personClient(cred.idToken).call('registerPerson', handle ? { handle } : {});
  } catch (e) {
    restorePersonRaw(before); // §34.3: every refusal, and a Mission Control that can't be reached
    if (e instanceof McError && e.code === 'unreachable') throw new OrbitError(`can't reach Orbit's sign-in: check the network and rerun (${e.message})`, { code: 'unreachable', exitCode: 1 });
    const words = e instanceof McError ? refusalWords(e.code, { notInvited }) : null;
    if (words) throw new OrbitError(words, { code: e.code, exitCode: 1 });
    throw e;
  }
  const merged = { ...person, handle: reg?.handle ?? person.handle, displayName: reg?.displayName ?? person.displayName, stationIds: reg?.stationIds ?? person.stationIds };
  const path = writePerson(merged);
  return { person: merged, path };
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['open', 'json'] });
  const config = readConfig();
  const { person: merged, path: p } = await signInAndRegister({
    config, emulatorUser: args['emulator-user'] && args['emulator-user'] !== true ? args['emulator-user'] : null,
    port: args.port && args.port !== true ? Number(args.port) : 0, open: args.open !== false, handle: args.handle && args.handle !== true ? String(args.handle) : null,
  });
  const mode = fileMode(p); // §37 W21: null on win32, and the words drop "(mode …)"
  if (args.json) console.log(JSON.stringify({ uid: merged.uid, handle: merged.handle, stationIds: merged.stationIds, path: p, mode }));
  else console.log(`signed in as ${merged.handle ?? merged.uid} (station${merged.stationIds.length === 1 ? '' : 's'} ${merged.stationIds.join(', ') || 'none'}); stored in ${p}${mode ? ` (mode ${mode})` : ''}. Next: orbit seat add --ground`);
  return 0;
}
