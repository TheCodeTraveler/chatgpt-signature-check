// Checks that the shell passed on the arguments of the README's curl command unchanged.
const expected = [
  '-I',
  '-A',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
  'http://localhost:3000/',
];
const received = process.argv.slice(2);
const same = JSON.stringify(received) === JSON.stringify(expected);
console.log(same ? 'ok    the shell passed on the four arguments unchanged' : `FAIL  received: ${JSON.stringify(received)}`);
process.exitCode = same ? 0 : 1;
