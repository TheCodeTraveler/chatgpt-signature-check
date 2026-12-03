// Runs the Next.js app with Vouched KYA the way the README describes, and checks the line it
// logs for three kinds of visit: an ordinary browser, a visitor that only claims to be ChatGPT,
// and a request signed with a key that Vouched KYA does not know.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'nextjs-vouched-kya');
const PORT = '3997';
const windows = process.platform === 'win32';
const next = path.join(app, 'node_modules', 'next', 'dist', 'bin', 'next');
const server = spawn(process.execPath, [next, 'dev', '--port', PORT], {
  cwd: app,
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: !windows, // its own process group, so everything it starts can be stopped with it
});
let log = '';
server.stdout.on('data', (chunk) => (log += chunk));
server.stderr.on('data', (chunk) => (log += chunk));
const stop = () => {
  try {
    if (windows) execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-server.pid, 'SIGTERM');
  } catch {
    // it already stopped
  }
};

const url = `http://localhost:${PORT}/`;
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const FAKE_CHATGPT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const visit = async (headers) => {
  const response = await fetch(url, { headers, redirect: 'manual' });
  await response.arrayBuffer();
  return response.status;
};

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok) failures += 1;
};

try {
  // 1. An ordinary browser. The first request also waits for the app to start and compile.
  let status = 0;
  for (let attempt = 0; attempt < 120 && status !== 200; attempt += 1) {
    try {
      status = await visit({ 'User-Agent': CHROME });
    } catch {
      await sleep(2000);
    }
  }
  check('the app answers on localhost', status === 200, `HTTP ${status}`);

  // 2. A visitor that only claims to be ChatGPT in its user agent.
  await visit({ 'User-Agent': FAKE_CHATGPT });

  // 3. A request with a valid Web Bot Auth signature from a key nobody publishes.
  const key = crypto.generateKeyPairSync('ed25519');
  const { kty, crv, x } = key.publicKey.export({ format: 'jwk' });
  const keyid = crypto.createHash('sha256').update(JSON.stringify({ crv, kty, x })).digest('base64url');
  const now = Math.floor(Date.now() / 1000);
  const agent = '"https://signed-agent.example"';
  const params = `("@authority" "signature-agent");created=${now};expires=${now + 60};keyid="${keyid}";alg="ed25519";nonce="${crypto.randomBytes(64).toString('base64')}";tag="web-bot-auth"`;
  const base = [`"@authority": localhost:${PORT}`, `"signature-agent": ${agent}`, `"@signature-params": ${params}`].join('\n');
  await visit({
    'User-Agent': CHROME,
    'Signature-Agent': agent,
    'Signature-Input': `sig1=${params}`,
    Signature: `sig1=:${crypto.sign(null, Buffer.from(base), key.privateKey).toString('base64')}:`,
  });

  const expected = [
    ['an ordinary browser is logged as unsigned', /^\/: Permit IncompleteData\s+\(0%\) none$/m],
    ['a visitor that only claims to be ChatGPT is matched by pattern', /^\/: Permit AiAgent ChatGPT \(100%\) pattern$/m],
    ['a signature from an unknown key is noticed but not verified', /^\/: Permit IncompleteData\s+\(100%\) none$/m],
  ];
  for (let waited = 0; waited < 20 && !expected.every(([, pattern]) => pattern.test(log)); waited += 1) await sleep(500);
  for (const [name, pattern] of expected) check(name, pattern.test(log), pattern.exec(log)?.[0] ?? 'no such line');
} finally {
  stop();
}
console.log('--- what the app printed');
console.log(log.trimEnd());
console.log('---');
console.log(`\n${failures === 0 ? 'All smoke checks passed.' : `${failures} smoke check(s) failed.`}`);
process.exit(failures === 0 ? 0 : 1);
