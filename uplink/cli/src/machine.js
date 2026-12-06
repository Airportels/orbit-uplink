// §57.4, §57.1 (Uplink 0.19.0): this computer's name, which `orbit status` sends as heartbeat.machine for a ground seat. macOS asks
// `scutil --get ComputerName` (the name the person sees in System Settings), Windows reads COMPUTERNAME, anything else takes the host
// name without a trailing `.local`. Trimmed; null on any failure or an empty answer: then no `machine` is sent. Mission Control keeps a
// good name (1–60 code points, none in Cc, Cf, Zl or Zp) and drops a bad one, and once a person has renamed the device in the Console,
// the device's own reports no longer change it (57.1): this file only reports what the computer calls itself.
// `o` is platform.js' context ({ platform, env, run }), `hostname` and `timeoutMs` (scutil's limit, 500 ms: status asks it inside the
// start hook's 1.5 seconds, and only for a ground seat), so a test can be any platform.
import { hostname as osHostname } from 'node:os';
import { ctx } from './platform.js';

/** The device's name, or null. Never throws. */
export function machineName(o = {}) {
  try {
    const c = ctx(o); // W2: the platform is platform.js' question
    const { platform, env } = c;
    let name = null;
    if (platform === 'darwin') {
      const r = c.run('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: o.timeoutMs ?? 500, stdio: ['ignore', 'pipe', 'ignore'] });
      name = r && r.status === 0 ? String(r.stdout ?? '') : null;
    } else if (platform === 'win32') {
      const key = Object.keys(env).find((k) => k.toUpperCase() === 'COMPUTERNAME');
      name = key ? env[key] : null;
    } else {
      name = (o.hostname ?? osHostname)();
      if (typeof name === 'string') name = name.trim().replace(/\.local\.?$/i, '');
    }
    if (typeof name !== 'string') return null;
    name = name.trim();
    return name ? name : null;
  } catch {
    return null;
  }
}
