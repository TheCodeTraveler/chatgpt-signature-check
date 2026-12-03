#!/usr/bin/env node
// chatgpt-signature-check/server.mjs
//
// Answers one question for every HTTP request it receives: did the request
// carry a Web Bot Auth signature (RFC 9421 HTTP Message Signatures), and does
// that signature verify against the keys OpenAI publishes for ChatGPT?
//
//   UNSIGNED         none of Signature, Signature-Input or Signature-Agent is present
//   SIGNED-VERIFIED  the signature verifies with a key from OpenAI's key directory
//   SIGNED-FAILED    a signature header is present but verification fails; the reason is given
//
// Run:            node server.mjs                 (Node.js 20 or newer, no dependencies)
// Control check:  node server.mjs --check <url>   (the public address of a running server)
// Self-test:      node server.mjs --self-test
// Help:           node server.mjs --help
//
// The verdict is the first line of every response and of every log entry.
// Steps for Windows, macOS and Linux are in README.md.

import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const OPENAI_DIRECTORY = 'https://chatgpt.com/.well-known/http-message-signatures-directory';
const DIRECTORY_URL = process.env.KEY_DIRECTORY_URL || OPENAI_DIRECTORY; // the override is for the self-test only
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || ''; // empty means this machine only: 127.0.0.1 and ::1
const CACHE_MS = 5 * 60 * 1000; // keep the key directory for 5 minutes
const CLOCK_SKEW_SECONDS = 60; // tolerance when comparing created and expires with this machine's clock
const SIGNATURE_HEADERS = { signature: 'Signature', 'signature-input': 'Signature-Input', 'signature-agent': 'Signature-Agent' };

// Show control characters as \xNN, so that text from a request cannot write terminal escape codes.
const printable = (text) =>
  String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

// Stop the process, but only after everything printed so far has been written out. Output to a
// console or a pipe can still be on its way when process.exit() is called directly.
function exit(code, message) {
  if (message) console.error(message);
  process.exitCode = code;
  process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
}

// A verification failure with one of the short reasons shown after "SIGNED-FAILED:".
class Failure extends Error {
  constructor(reason, detail) {
    super(detail);
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------
// Structured Fields (RFC 8941): the subset these headers use.
//
// A dictionary is `key=value, key=value`. A value is an item, or an inner list
// `(item item)`, and either can be followed by `;name=value` parameters. Each
// parsed value keeps `raw`, its exact text in the header, because RFC 9421
// signs that exact text.
// ---------------------------------------------------------------------------
function parseDictionary(text) {
  let i = 0;
  const fail = (what) => {
    throw new Error(`${what} at character ${i + 1} of: ${text}`);
  };
  const skipSpaces = () => {
    while (text[i] === ' ' || text[i] === '\t') i += 1;
  };
  const key = () => {
    const match = /^[a-z*][a-z0-9_.*-]*/.exec(text.slice(i));
    if (!match) fail('expected a key');
    i += match[0].length;
    return match[0];
  };
  const bareItem = () => {
    if (text[i] === '"') {
      let value = '';
      for (i += 1; text[i] !== '"'; i += 1) {
        if (text[i] === undefined) fail('unterminated string');
        if (text[i] === '\\') i += 1;
        value += text[i];
      }
      i += 1;
      return value;
    }
    if (text[i] === ':') {
      const end = text.indexOf(':', i + 1);
      if (end < 0) fail('unterminated byte sequence');
      const bytes = Buffer.from(text.slice(i + 1, end), 'base64');
      i = end + 1;
      return bytes;
    }
    if (text[i] === '?' && (text[i + 1] === '0' || text[i + 1] === '1')) {
      i += 2;
      return text[i - 1] === '1';
    }
    const match = /^(-?\d+(\.\d+)?|[A-Za-z*][A-Za-z0-9!#$%&'*+.^_`|~:/-]*)/.exec(text.slice(i));
    if (!match) fail('expected a value');
    i += match[0].length;
    return /^-?\d/.test(match[0]) ? Number(match[0]) : match[0];
  };
  const parameters = () => {
    const params = {};
    while (text[i] === ';') {
      i += 1;
      skipSpaces();
      const name = key();
      params[name] = text[i] === '=' ? ((i += 1), bareItem()) : true;
    }
    return params;
  };
  const item = () => {
    const start = i;
    const value = bareItem();
    const params = parameters();
    return { value, params, raw: text.slice(start, i) };
  };
  const memberValue = () => {
    if (text[i] !== '(') return item();
    const start = i;
    const items = [];
    i += 1;
    for (;;) {
      skipSpaces();
      if (text[i] === ')') break;
      if (text[i] === undefined) fail('unterminated inner list');
      items.push(item());
      if (text[i] !== ' ' && text[i] !== ')') fail('expected a space or a closing parenthesis');
    }
    i += 1;
    const params = parameters();
    return { items, params, raw: text.slice(start, i) };
  };

  const members = [];
  skipSpaces();
  while (i < text.length) {
    const name = key();
    if (text[i] === '=') {
      i += 1;
      members.push({ key: name, ...memberValue() });
    } else {
      const start = i; // a bare key means boolean true
      members.push({ key: name, value: true, params: parameters(), raw: `?1${text.slice(start, i)}` });
    }
    skipSpaces();
    if (i >= text.length) break;
    if (text[i] !== ',') fail('expected a comma');
    i += 1;
    skipSpaces();
    if (i >= text.length) fail('trailing comma');
  }
  return members;
}

// ---------------------------------------------------------------------------
// The key directory
// ---------------------------------------------------------------------------

// RFC 7638 JWK thumbprint. Web Bot Auth uses it as the keyid.
const thumbprint = ({ kty, crv, x }) =>
  crypto.createHash('sha256').update(JSON.stringify({ crv, kty, x })).digest('base64url');

let directory = null; // { fetchedAt, keys: [{ thumbprint, kid, nbf, exp, publicKey }] }

async function loadDirectory({ refresh = false } = {}) {
  const age = directory ? Date.now() - directory.fetchedAt : Infinity;
  if (age < (refresh ? 30_000 : CACHE_MS)) return directory;
  try {
    const response = await fetch(DIRECTORY_URL, {
      headers: {
        Accept: 'application/http-message-signatures-directory+json, application/json',
        'User-Agent': 'chatgpt-signature-check/1.0',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { keys = [] } = await response.json();
    directory = {
      fetchedAt: Date.now(),
      keys: keys
        .filter((jwk) => jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && typeof jwk.x === 'string')
        .map((jwk) => ({
          thumbprint: thumbprint(jwk),
          kid: jwk.kid,
          nbf: jwk.nbf,
          exp: jwk.exp,
          publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' }),
        })),
    };
  } catch (err) {
    if (!directory) throw new Failure('key directory unavailable', `could not fetch ${DIRECTORY_URL}: ${err.cause?.code ?? err.message}`);
    console.log(`Could not refresh the key directory (${err.cause?.code ?? err.message}); using the copy from ${new Date(directory.fetchedAt).toISOString()}.`);
  }
  return directory;
}

const findKey = (keys, keyid) => keys.find((key) => key.thumbprint === keyid || key.kid === keyid);

const iso = (seconds) => new Date(seconds * 1000).toISOString();

// ---------------------------------------------------------------------------
// Verification (RFC 9421 and the Web Bot Auth draft)
// ---------------------------------------------------------------------------

// The value of one covered component, taken from the request as it arrived.
function componentValue(req, component) {
  const name = component.value;
  const paramNames = Object.keys(component.params);
  if (typeof name !== 'string') throw new Failure('unsupported component', component.raw);

  if (name.startsWith('@')) {
    if (paramNames.length > 0) throw new Failure('unsupported component', component.raw);
    // Behind a tunnel the TLS is terminated upstream, so trust X-Forwarded-Proto for the scheme.
    const scheme = (req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim().toLowerCase();
    // The Host header is the name the client asked for, also behind a tunnel.
    const defaultPort = scheme === 'https' ? ':443' : ':80';
    let authority = (req.headers.host ?? '').toLowerCase();
    if (authority.endsWith(defaultPort)) authority = authority.slice(0, -defaultPort.length);
    const queryStart = req.url.indexOf('?');
    const path = queryStart < 0 ? req.url : req.url.slice(0, queryStart);
    switch (name) {
      case '@method':
        return req.method;
      case '@authority':
        return authority;
      case '@scheme':
        return scheme;
      case '@path':
        return path || '/';
      case '@query':
        return queryStart < 0 ? '?' : req.url.slice(queryStart);
      case '@target-uri':
        return `${scheme}://${authority}${req.url}`;
      default:
        throw new Failure('unsupported component', component.raw);
    }
  }

  // Any header field. Node lower-cases header names and joins repeated fields with ", ".
  const header = req.headers[name.toLowerCase()];
  if (header === undefined) throw new Failure('missing header', `the signature covers "${name}", which is not in the request`);
  const value = Array.isArray(header) ? header.join(', ') : header;
  if (paramNames.length === 0) return value;

  // "signature-agent";key="sig1" covers one member of a dictionary header.
  if (paramNames.length === 1 && typeof component.params.key === 'string') {
    let members;
    try {
      members = parseDictionary(value);
    } catch {
      throw new Failure('malformed header', `the signature covers the "${component.params.key}" entry of "${name}", but that header is not a dictionary: ${value}`);
    }
    const member = members.find((entry) => entry.key === component.params.key);
    if (!member) throw new Failure('missing header', `the "${name}" header has no "${component.params.key}" entry`);
    return member.raw;
  }
  throw new Failure('unsupported component', component.raw);
}

// Check the signature that Signature-Input describes under one label.
async function verifyLabel(req, input, signatures) {
  const label = input.key;
  const { keyid, alg, created, expires } = input.params;
  const check = { label, keyid, base: null };
  try {
    const signature = signatures.find((entry) => entry.key === label)?.value;
    if (!Buffer.isBuffer(signature)) throw new Failure('missing header', `the Signature header has no "${label}" entry to go with Signature-Input`);
    if (alg !== undefined && alg !== 'ed25519') throw new Failure('unsupported algorithm', `alg="${alg}"; this check verifies Ed25519 only`);

    // The signature base (RFC 9421, section 2.5): one line per covered component,
    // in the order listed, each keeping its parameters. The last line repeats the
    // Signature-Input value for this label exactly as it was sent.
    const lines = input.items.map((component) => `${component.raw}: ${componentValue(req, component)}`);
    lines.push(`"@signature-params": ${input.raw}`);
    check.base = lines.join('\n');

    if (typeof keyid !== 'string') throw new Failure('unknown keyid', 'Signature-Input has no keyid parameter');
    let { keys } = await loadDirectory();
    if (!findKey(keys, keyid)) ({ keys } = await loadDirectory({ refresh: true })); // a key may have just been added
    const key = findKey(keys, keyid);
    if (!key) {
      const listed = keys.map((entry) => entry.thumbprint).join(', ') || 'no Ed25519 keys';
      throw new Failure('unknown keyid', `keyid "${keyid}" is not in ${DIRECTORY_URL}, which lists: ${listed}`);
    }

    if (!crypto.verify(null, Buffer.from(check.base, 'utf8'), key.publicKey, signature)) {
      throw new Failure('bad signature', `the signature does not match the signature base below for key ${keyid}`);
    }

    // The signature is genuine. Now check that it is current.
    const now = Date.now() / 1000;
    if (typeof created === 'number' && created > now + CLOCK_SKEW_SECONDS) {
      throw new Failure('created in the future', `the signature is valid, but created=${created} (${iso(created)}) is ${Math.round(created - now)} seconds ahead of this machine's clock`);
    }
    if (typeof expires === 'number' && now > expires + CLOCK_SKEW_SECONDS) {
      throw new Failure('expired', `the signature is valid, but it expired at ${iso(expires)}, ${Math.round(now - expires)} seconds ago`);
    }
    return { ...check, ok: true, detail: `verifies with key ${keyid} from ${DIRECTORY_URL}` };
  } catch (err) {
    if (!(err instanceof Failure)) throw err;
    return { ...check, ok: false, reason: err.reason, detail: err.message };
  }
}

// Decide the verdict for one request.
async function examine(req) {
  const present = Object.keys(SIGNATURE_HEADERS).filter((name) => req.headers[name] !== undefined);
  if (present.length === 0) {
    return { verdict: 'UNSIGNED', detail: 'None of Signature, Signature-Input or Signature-Agent is present.' };
  }
  const failed = (reason, detail, checks = []) => ({ verdict: 'SIGNED-FAILED', reason, detail, checks });

  const missing = Object.keys(SIGNATURE_HEADERS).filter((name) => !present.includes(name));
  if (missing.length > 0) {
    const names = (list) => list.map((name) => SIGNATURE_HEADERS[name]).join(' and ');
    return failed('missing header', `The request has ${names(present)} but not ${names(missing)}.`);
  }

  let inputs;
  let signatures;
  try {
    inputs = parseDictionary(req.headers['signature-input']).filter((entry) => entry.items);
    signatures = parseDictionary(req.headers.signature);
    if (inputs.length === 0) throw new Error('Signature-Input lists no covered components');
  } catch (err) {
    return failed('malformed header', err.message);
  }

  // Any label counts, not only sig1. One verifying signature is enough.
  const checks = [];
  for (const input of inputs) checks.push(await verifyLabel(req, input, signatures));
  const verified = checks.find((check) => check.ok);
  const detail = checks.map((check) => `Signature "${check.label}": ${check.detail}`).join('\n');
  return verified ? { verdict: 'SIGNED-VERIFIED', detail, checks } : failed(checks[0].reason, detail, checks);
}

// The plain-text report: sent as the response and written to the log.
function report(req, result) {
  const lines = [
    result.verdict === 'SIGNED-FAILED' ? `SIGNED-FAILED: ${result.reason}` : result.verdict,
    result.detail,
    '',
    `Time:        ${new Date().toISOString()}`,
    `Request:     ${req.method} ${req.url}`,
    `Host:        ${req.headers.host ?? '(none)'}`,
    `User-Agent:  ${req.headers['user-agent'] ?? '(none)'}`,
    `Client:      ${req.socket.remoteAddress}${req.headers['x-forwarded-for'] ? ` (X-Forwarded-For: ${req.headers['x-forwarded-for']})` : ''}`,
  ];
  for (const check of result.checks ?? []) {
    if (!check.base) continue;
    lines.push('', `Signature base rebuilt for "${check.label}":`);
    for (const line of check.base.split('\n')) lines.push(`  ${line}`);
  }
  lines.push('', `Request headers received (${req.rawHeaders.length / 2}):`);
  for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`  ${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
  return printable(lines.join('\n'));
}

async function start() {
  let directoryUrl;
  try {
    directoryUrl = new URL(DIRECTORY_URL);
  } catch {
    return exit(1, `KEY_DIRECTORY_URL is not a URL: ${DIRECTORY_URL}`);
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(directoryUrl.hostname);
  if (directoryUrl.protocol !== 'https:' && !loopback) return exit(1, 'KEY_DIRECTORY_URL must be an https URL.');
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) return exit(1, `PORT must be a port number, not "${process.env.PORT}".`);

  // Fetch the keys first, so the log starts with what the directory publishes right now.
  console.log(`Key directory: ${DIRECTORY_URL}`);
  try {
    const { keys } = await loadDirectory();
    console.log(`Keys published there now (${keys.length}):`);
    for (const key of keys) {
      const validity = [key.nbf && `from ${iso(key.nbf)}`, key.exp && `until ${iso(key.exp)}`].filter(Boolean).join(' ');
      console.log(`  ${key.thumbprint}${validity ? `, valid ${validity}` : ''}`);
    }
  } catch (err) {
    console.log(`Warning: ${err.message}. Unsigned requests are still reported. Signed requests cannot be verified until the directory is reachable.`);
  }

  const answer = async (req, res) => {
    let result;
    try {
      result = await examine(req);
    } catch (err) {
      result = { verdict: 'SIGNED-FAILED', reason: 'internal error', detail: err.stack };
    }
    const text = report(req, result);
    console.log(`${text}\n${'-'.repeat(72)}`);
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(`${text}\n`);
  };

  // Listen on this machine only, unless HOST says otherwise: a tunnel connects from this
  // machine, so nothing else has to reach the port. "localhost" can mean 127.0.0.1 or ::1
  // depending on the system, so listen on both.
  const hosts = HOST ? [HOST] : ['127.0.0.1', '::1'];
  let port = PORT;
  for (const host of hosts) {
    const server = http.createServer(answer);
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
    } catch (err) {
      if (!HOST && host === '::1' && err.code !== 'EADDRINUSE') {
        console.log(`Note: this machine has no IPv6 loopback address (${err.code}), so the server listens on 127.0.0.1 only.`);
        continue;
      }
      return exit(1, `Could not listen on ${host} port ${port}: ${err.message}`);
    }
    port = server.address().port; // PORT=0 lets the system choose; use the same port for the second address
  }
  const name = !HOST ? 'localhost' : HOST.includes(':') ? `[${HOST_NAME}]` : HOST;
  console.log(`Listening on http://${name}:${port}`);
  console.log('-'.repeat(72));
}

// ---------------------------------------------------------------------------
// Control check: node server.mjs --check https://your-public-address/
//
// Sends two requests to a running copy of this server through its public
// address: one without signature headers, and one signed with a throwaway key
// in the layout ChatGPT uses. The server must report the second one as
// "unknown keyid" and must have rebuilt the same signature base that was
// signed here. That shows the path (tunnel, proxy, CDN) delivers signature
// headers unchanged, so UNSIGNED for a real visitor means the visitor did not
// sign.
// ---------------------------------------------------------------------------
async function checkPath(target, print = console.log) {
  const done = (ok, summary, explanation) => {
    print(`\n${summary}. ${explanation}`);
    return { ok, summary };
  };
  const unreachable = () =>
    done(false, 'FAIL: address not reachable', 'Check that "node server.mjs" is running and that the address forwards to its port.');

  let url;
  try {
    url = new URL(target);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('not http');
  } catch {
    return done(false, 'FAIL: address not reachable', `"${printable(target)}" is not an http or https address.`);
  }

  // Request the address and pick this server's report apart.
  const visit = async (headers = {}) => {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'chatgpt-signature-check/1.0 (control request)', ...headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });
    const lines = (await response.text()).split('\n');
    const section = (title) => {
      const start = lines.findIndex((line) => line.startsWith(title));
      if (start < 0) return null;
      const body = [];
      for (let i = start + 1; i < lines.length && lines[i].startsWith('  '); i += 1) body.push(lines[i].slice(2));
      return body;
    };
    const headerLines = section('Request headers received');
    const received = {};
    for (const line of headerLines ?? []) {
      const colon = line.indexOf(': ');
      received[line.slice(0, colon).toLowerCase()] = line.slice(colon + 2);
    }
    return {
      status: response.status,
      verdict: lines[0],
      isReport: headerLines !== null,
      received,
      base: section('Signature base rebuilt for "sig1"')?.join('\n') ?? null,
    };
  };
  const noAnswer = (err) => print(`   FAIL  no answer: ${err.cause?.code ?? err.message}`);
  const notOurs = (page) =>
    print(`   FAIL  the answer did not come from this server (HTTP ${page.status}, first line: ${printable(page.verdict.slice(0, 80))})`);

  print(`Control check for ${url.href}\n`);
  print('1. A request without signature headers');
  let plain;
  try {
    plain = await visit();
  } catch (err) {
    noAnswer(err);
    return unreachable();
  }
  if (!plain.isReport || plain.verdict !== 'UNSIGNED') {
    notOurs(plain);
    return unreachable();
  }
  print('   ok    the address reaches this server, which answered UNSIGNED');

  print('2. A request signed with a throwaway key, in the layout ChatGPT uses');
  const key = crypto.generateKeyPairSync('ed25519');
  const keyid = thumbprint(key.publicKey.export({ format: 'jwk' }));
  const now = Math.floor(Date.now() / 1000);
  const agent = '"https://signature-check.invalid"';
  const nonce = crypto.randomBytes(64).toString('base64url');
  const params = `("@authority" "@method" "@path" "signature-agent");created=${now};keyid="${keyid}";expires=${now + 300};nonce="${nonce}";tag="web-bot-auth";alg="ed25519"`;
  const base = [
    `"@authority": ${url.host}`,
    '"@method": GET',
    `"@path": ${url.pathname}`,
    `"signature-agent": ${agent}`,
    `"@signature-params": ${params}`,
  ].join('\n');
  const sent = {
    'Signature-Agent': agent,
    'Signature-Input': `sig1=${params}`,
    Signature: `sig1=:${crypto.sign(null, Buffer.from(base), key.privateKey).toString('base64')}:`,
  };
  let signed;
  try {
    signed = await visit(sent);
  } catch (err) {
    noAnswer(err);
    return unreachable();
  }
  if (!signed.isReport) {
    notOurs(signed);
    return unreachable();
  }

  const arrived = (name) => signed.received[name.toLowerCase()];
  const lost = Object.keys(sent).filter((name) => arrived(name) === undefined);
  if (lost.length > 0) {
    print(`   FAIL  these headers did not arrive: ${lost.join(', ')}`);
    return done(false, 'FAIL: headers removed', 'Something between this command and the server removes signature headers, so results for real visitors through this address are not reliable.');
  }
  print('   ok    Signature, Signature-Input and Signature-Agent arrived');

  const altered = Object.keys(sent).filter((name) => arrived(name) !== sent[name]);
  if (altered.length > 0 || signed.base !== base) {
    if (altered.length > 0) print(`   FAIL  these headers arrived with a different value: ${altered.join(', ')}`);
    const rebuilt = (signed.base ?? '').split('\n');
    base.split('\n').forEach((line, i) => {
      if (line !== rebuilt[i]) print(`   FAIL  signed here:        ${line}\n         rebuilt by server:  ${printable(rebuilt[i] ?? '(nothing)')}`);
    });
    return done(false, 'FAIL: signed value changed', 'A value that ChatGPT signs is changed on the way (a rewritten Host header is the usual cause), so a genuine signature would be reported as "bad signature" through this address.');
  }
  print('   ok    the server rebuilt the same signature base that was signed here');

  if (!['SIGNED-FAILED: unknown keyid', 'SIGNED-FAILED: key directory unavailable'].includes(signed.verdict)) {
    print(`   FAIL  unexpected verdict: ${printable(signed.verdict)}`);
    return done(false, 'FAIL: unexpected answer', 'The server should answer "SIGNED-FAILED: unknown keyid" to a key that OpenAI does not publish.');
  }
  print(`   ok    the server answered "${signed.verdict}", as expected for a key that OpenAI does not publish`);
  if (signed.verdict.endsWith('unavailable')) {
    print("   note  the server could not fetch OpenAI's key directory, so it cannot verify real signatures yet. See the first lines it printed.");
  }
  return done(true, 'PASS', 'This address delivers signature headers unchanged. If the server reports a visitor as UNSIGNED, the visitor did not send them.');
}

// ---------------------------------------------------------------------------
// Self-test: node server.mjs --self-test
//
// Starts a throwaway key directory on this machine, starts this server against
// it (through KEY_DIRECTORY_URL), and sends requests that must produce each
// verdict. Every signature base below is written out by hand, so the test does
// not share code with the verifier above. It then runs the control check
// against that server, directly and through three stand-in tunnels.
// ---------------------------------------------------------------------------
async function selfTest() {
  const HOST_NAME = 'demo.example';
  const AGENT = '"https://chatgpt.com"';
  const now = Math.floor(Date.now() / 1000);
  const trusted = crypto.generateKeyPairSync('ed25519'); // published in the test directory
  const stranger = crypto.generateKeyPairSync('ed25519'); // not published anywhere
  const jwk = trusted.publicKey.export({ format: 'jwk' });
  const kid = thumbprint(jwk);
  const strangerKid = thumbprint(stranger.publicKey.export({ format: 'jwk' }));
  const nonce = () => crypto.randomBytes(64).toString('base64');
  const signBase = (key, lines, params) =>
    crypto.sign(null, Buffer.from([...lines, `"@signature-params": ${params}`].join('\n')), key.privateKey).toString('base64');
  const fresh = `created=${now};expires=${now + 300}`;

  // Build the three headers for one signature.
  const signed = ({ label = 'sig1', key = trusted, keyid = kid, components, lines, window = fresh, agent = AGENT }) => {
    const params = `(${components});${window};keyid="${keyid}";alg="ed25519";nonce="${nonce()}";tag="web-bot-auth"`;
    return {
      'Signature-Agent': agent,
      'Signature-Input': `${label}=${params}`,
      Signature: `${label}=:${signBase(key, lines, params)}:`,
    };
  };
  const minimal = { components: '"@authority" "signature-agent"', lines: [`"@authority": ${HOST_NAME}`, `"signature-agent": ${AGENT}`] };

  // The component order and parameter order ChatGPT's agent used in a 2025 capture.
  const openAiParams = `("@authority" "@method" "@path" "signature-agent");created=${now};keyid="${kid}";expires=${now + 3600};nonce="${nonce()}";tag="web-bot-auth";alg="ed25519"`;
  const openAiLines = [`"@authority": ${HOST_NAME}`, '"@method": GET', '"@path": /2/events', `"signature-agent": ${AGENT}`];

  const strangerFirst = signed({ ...minimal, label: 'other', key: stranger, keyid: strangerKid });
  const trustedSecond = signed({ ...minimal, label: 'sig2' });

  // Two published signatures that this file did not create.
  //
  // 1. A request ChatGPT's agent sent in August 2025, with the key OpenAI published then.
  //    Source: https://chairnerd.seatgeek.com/chasing-signature
  //    It is long past its expiry, and "expired" is only reported after the signature
  //    itself has verified, so the expected verdict is SIGNED-FAILED: expired.
  const openAiKey2025 = { kty: 'OKP', crv: 'Ed25519', x: '7F_3jDlxaquwh291MiACkcS3Opq88NksyHiakzS-Y1g', kid: 'otMqcjr17mGyruktGvJU8oojQTSMHlVm7uO-lrcqbdg' };
  const chatGpt2025 = {
    'Signature-Agent': '"https://chatgpt.com"',
    'Signature-Input': 'sig1=("@authority" "@method" "@path" "signature-agent");created=1754904031;keyid="otMqcjr17mGyruktGvJU8oojQTSMHlVm7uO-lrcqbdg";expires=1754907631;nonce="e4DAqAsy0-wYYNXqJhtW4fWySSbigxcU6nuqaBQnzky8vMtci4g6WYHSdnSWMS4oiOCxx5s9wBq5Q9ipbqdJZg";tag="web-bot-auth";alg="ed25519"',
    Signature: 'sig1=:HMum+uuZ2Xy3H/v+W1V5+YFhT9rOEefm5/MJOPaon2Spib8KQRdSwHpz+rS8jj9A4viGptVWLGFUvFGxgdlwDw==:',
  };
  // 2. The Ed25519 example from RFC 9421, Appendix B.2.6 (https://www.rfc-editor.org/rfc/rfc9421.html).
  //    The RFC example has no Signature-Agent header, so one is added here. It is not signed.
  const rfcKey = { kty: 'OKP', crv: 'Ed25519', x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs', kid: 'test-key-ed25519' };
  const rfcExample = {
    Date: 'Tue, 20 Apr 2021 02:07:55 GMT',
    'Content-Type': 'application/json',
    'Content-Length': '18',
    'Signature-Agent': '"https://example.com"',
    'Signature-Input': 'sig-b26=("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
    Signature: 'sig-b26=:wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==:',
  };

  const cases = [
    ['no signature headers', 'UNSIGNED', {}],
    ['Signature-Agent as a plain string', 'SIGNED-VERIFIED', { headers: signed(minimal) }],
    ['the layout ChatGPT used in 2025', 'SIGNED-VERIFIED', {
      path: '/2/events?per_page=1',
      headers: { 'Signature-Agent': AGENT, 'Signature-Input': `sig1=${openAiParams}`, Signature: `sig1=:${signBase(trusted, openAiLines, openAiParams)}:` },
    }],
    ['Signature-Agent as a dictionary, label "chatgpt"', 'SIGNED-VERIFIED', {
      headers: signed({
        label: 'chatgpt',
        agent: 'chatgpt="https://chatgpt.com"',
        components: '"@authority" "signature-agent";key="chatgpt"',
        lines: [`"@authority": ${HOST_NAME}`, '"signature-agent";key="chatgpt": "https://chatgpt.com"'],
      }),
    }],
    ['every supported derived component and a header field', 'SIGNED-VERIFIED', {
      path: '/a/b?x=1&y=2',
      headers: {
        'X-Forwarded-Proto': 'https',
        ...signed({
          components: '"@method" "@scheme" "@authority" "@path" "@query" "@target-uri" "user-agent" "signature-agent"',
          lines: ['"@method": GET', '"@scheme": https', `"@authority": ${HOST_NAME}`, '"@path": /a/b', '"@query": ?x=1&y=2', `"@target-uri": https://${HOST_NAME}/a/b?x=1&y=2`, '"user-agent": self-test/1.0', `"signature-agent": ${AGENT}`],
        }),
      },
    }],
    ['two signatures, the second one verifies', 'SIGNED-VERIFIED', {
      headers: {
        'Signature-Agent': AGENT,
        'Signature-Input': `${strangerFirst['Signature-Input']}, ${trustedSecond['Signature-Input']}`,
        Signature: `${strangerFirst.Signature}, ${trustedSecond.Signature}`,
      },
    }],
    ['only Signature-Agent is sent', 'SIGNED-FAILED: missing header', { headers: { 'Signature-Agent': AGENT } }],
    ['a covered header is not in the request', 'SIGNED-FAILED: missing header', {
      headers: signed({ components: '"@authority" "x-not-sent"', lines: [`"@authority": ${HOST_NAME}`, '"x-not-sent": 1'] }),
    }],
    ['signed with a key that is not in the directory', 'SIGNED-FAILED: unknown keyid', {
      headers: signed({ ...minimal, key: stranger, keyid: strangerKid }),
    }],
    ['expired an hour ago', 'SIGNED-FAILED: expired', {
      headers: signed({ ...minimal, window: `created=${now - 7200};expires=${now - 3600}` }),
    }],
    ['created an hour from now', 'SIGNED-FAILED: created in the future', {
      headers: signed({ ...minimal, window: `created=${now + 3600};expires=${now + 7200}` }),
    }],
    ['covers @status, which a request does not have', 'SIGNED-FAILED: unsupported component', {
      headers: signed({ components: '"@authority" "@status"', lines: [`"@authority": ${HOST_NAME}`, '"@status": 200'] }),
    }],
    ['signed for another host', 'SIGNED-FAILED: bad signature', { host: 'other.example', headers: signed(minimal) }],
    ['a real ChatGPT agent request from August 2025: genuine, long expired', 'SIGNED-FAILED: expired', {
      host: 'api.seatgeek.com',
      path: '/2/events',
      headers: chatGpt2025,
    }],
    ['that same request with its path changed', 'SIGNED-FAILED: bad signature', { host: 'api.seatgeek.com', path: '/2/event', headers: chatGpt2025 }],
    ['the RFC 9421 Appendix B.2.6 example', 'SIGNED-VERIFIED', {
      method: 'POST',
      host: 'example.com',
      path: '/foo?param=Value&Pet=dog',
      headers: rfcExample,
      body: '{"hello": "world"}',
    }],
  ];

  const keyDirectory = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/http-message-signatures-directory+json' });
    res.end(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig' }, openAiKey2025, rfcKey] }));
  });
  await new Promise((resolve) => keyDirectory.listen(0, '127.0.0.1', resolve));

  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', KEY_DIRECTORY_URL: `http://127.0.0.1:${keyDirectory.address().port}/` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /Listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (match) resolve(Number(match[1]));
    });
    child.on('exit', () => reject(new Error('the server stopped before it started listening')));
  });

  const send = ({ method = 'GET', path = '/', host = HOST_NAME, headers = {}, body }) =>
    new Promise((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port, path, method, headers: { Host: host, 'User-Agent': 'self-test/1.0', ...headers } },
        (response) => {
          let text = '';
          response.on('data', (chunk) => (text += chunk));
          response.on('end', () => resolve(text.split('\n')[0]));
        },
      );
      request.on('error', reject);
      request.end(body);
    });

  let failures = 0;
  const record = (name, result, expected) => {
    const ok = result === expected;
    if (!ok) failures += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${result}${ok ? '' : `   (expected ${expected})`}`);
  };
  for (const [name, expected, request] of cases) record(name, await send(request), expected);

  // The control check (--check): straight to the server, then through three stand-in tunnels.
  // One forwards everything, one drops the signature headers, and one rewrites Host.
  const tunnel = (change) =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const options = { host: '127.0.0.1', port, path: req.url, method: req.method, headers: change({ ...req.headers }) };
        const forward = http.request(options, (answer) => {
          res.writeHead(answer.statusCode, answer.headers);
          answer.pipe(res);
        });
        forward.on('error', () => res.destroy());
        req.pipe(forward);
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
  const withoutSignature = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !(name in SIGNATURE_HEADERS)));
  const controls = [
    ['control check, straight to the server', 'PASS', null],
    ['control check through a tunnel that forwards everything', 'PASS', (headers) => headers],
    ['control check through a tunnel that drops the signature headers', 'FAIL: headers removed', withoutSignature],
    ['control check through a tunnel that rewrites Host', 'FAIL: signed value changed', (headers) => ({ ...headers, host: 'rewritten.example' })],
  ];
  for (const [name, expected, change] of controls) {
    const server = change ? await tunnel(change) : null;
    const result = await checkPath(`http://127.0.0.1:${server ? server.address().port : port}/`, () => {});
    record(name, result.summary, expected);
    server?.close();
  }

  child.kill();
  keyDirectory.close();
  const total = cases.length + controls.length;
  console.log(`\n${total - failures} of ${total} checks passed.`);
  exit(failures === 0 ? 0 : 1);
}

const USAGE = `Usage:
  node server.mjs                 Start the server.
  node server.mjs --check <url>   Send a control request to a running server through <url>,
                                  its public address, and confirm that signature headers
                                  arrive unchanged.
  node server.mjs --self-test     Run the built-in checks. Needs no network access.
  node server.mjs --help          Show this text.

Environment variables:
  PORT   The port to listen on. Default: 8787.
  HOST   The address to listen on. Default: this machine only (127.0.0.1 and ::1).

Steps for Windows, macOS and Linux are in README.md.`;

const args = process.argv.slice(2);
if (args.length === 0) await start();
else if (args.length === 1 && args[0] === '--self-test') await selfTest();
else if (args.length === 2 && args[0] === '--check') exit((await checkPath(args[1])).ok ? 0 : 1);
else if (args.length === 1 && ['--help', '-h'].includes(args[0])) console.log(USAGE);
else exit(1, USAGE);
