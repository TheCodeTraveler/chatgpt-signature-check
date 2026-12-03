// Runs server.mjs the way the README describes, on this runner's operating system: starts it,
// visits it on each address of this machine, and runs the control check against it.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const serverPath = path.join(root, 'server.mjs');
const PORT = '8799';
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const server = spawn(process.execPath, [serverPath], { env: { ...process.env, PORT, HOST: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
server.stderr.on('data', (chunk) => (output += chunk));
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`the server did not start within 60 seconds. It printed:\n${output}`)), 60_000);
  server.stdout.on('data', (chunk) => {
    output += chunk;
    if (output.includes('Listening on')) {
      clearTimeout(timer);
      resolve();
    }
  });
  server.on('exit', (code) => reject(new Error(`the server stopped with exit code ${code}. It printed:\n${output}`)));
});
console.log('--- what the server printed when it started');
console.log(output.trimEnd());
console.log('---');
check('the server listens on localhost', output.includes(`Listening on http://localhost:${PORT}`));
const live = /Keys published there now \((\d+)\)/.exec(output);
console.log(live ? `note  OpenAI's key directory answered this machine with ${live[1]} keys` : "note  OpenAI's key directory could not be fetched from this machine; the server runs without it");

const firstLine = async (url) => {
  try {
    const response = await fetch(url);
    return (await response.text()).split('\n')[0];
  } catch (err) {
    return `no answer (${err.cause?.code ?? err.message})`;
  }
};
check('http://localhost answers UNSIGNED', (await firstLine(`http://localhost:${PORT}/`)) === 'UNSIGNED');
check('http://127.0.0.1 answers UNSIGNED', (await firstLine(`http://127.0.0.1:${PORT}/`)) === 'UNSIGNED');
const ipv6 = await firstLine(`http://[::1]:${PORT}/`);
if (output.includes('no IPv6 loopback')) console.log(`note  this machine has no IPv6 loopback address (${ipv6})`);
else check('http://[::1] answers UNSIGNED', ipv6 === 'UNSIGNED', ipv6);

const run = (args, env = {}) => spawnSync(process.execPath, [serverPath, ...args], { env: { ...process.env, HOST: '', ...env }, encoding: 'utf8' });
const lastLine = (text) => text.trimEnd().split('\n').at(-1);

const control = run(['--check', `http://localhost:${PORT}/`]);
check('the control check passes against the running server', control.status === 0 && lastLine(control.stdout).startsWith('PASS.'), lastLine(control.stdout));
const nobody = run(['--check', 'http://127.0.0.1:9/']);
check('the control check fails for an address nothing listens on', nobody.status === 1 && lastLine(nobody.stdout).startsWith('FAIL: address not reachable.'), lastLine(nobody.stdout));
const help = run(['--help']);
check('--help prints the usage and exits with 0', help.status === 0 && help.stdout.includes('--self-test') && lastLine(help.stdout).endsWith('README.md.'));
const unknown = run(['--nope']);
check('an unknown option prints the usage and exits with 1', unknown.status === 1 && lastLine(unknown.stderr).endsWith('README.md.'));
const badPort = run([], { PORT: 'notaport' });
check('a PORT that is not a number is refused', badPort.status === 1 && badPort.stderr.includes('not "notaport"'));
const busy = run([], { PORT });
check('a port that is already in use is reported', busy.status === 1 && busy.stderr.includes('Could not listen on'), busy.stderr.trim());
const everywhere = run(['--check', 'not a url']);
check('the control check refuses something that is not an address', everywhere.status === 1);

server.kill();
console.log(`\n${failures === 0 ? 'All smoke checks passed.' : `${failures} smoke check(s) failed.`}`);
process.exit(failures === 0 ? 0 : 1);
