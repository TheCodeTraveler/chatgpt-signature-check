# ChatGPT's Cloud browser stopped sending Web Bot Auth signatures

[![CI](https://github.com/TheCodeTraveler/chatgpt-signature-check/actions/workflows/ci.yml/badge.svg)](https://github.com/TheCodeTraveler/chatgpt-signature-check/actions/workflows/ci.yml)

On Mon, Nov 30, 2026, every visit from ChatGPT Work's Cloud browser to our demo site carried a Web Bot Auth signature that verified against OpenAI's published keys. Since Wed, Dec 2, 2026, the same visits arrive with no signature headers at all. This repository reproduces that on Windows, macOS and Linux.

**Summary**

- **Expected:** a visit from the Cloud browser carries `Signature`, `Signature-Input` and `Signature-Agent: "https://chatgpt.com"`, and the check prints `SIGNED-VERIFIED`.
- **Observed:** the visit carries none of the three headers, and the check prints `UNSIGNED`.
- **Reproduction 1:** `server.mjs`, one file that needs only Node.js. It contains no vendor code, and it verifies against OpenAI's own key directory.
- **Reproduction 2:** `nextjs-vouched-kya/`, the Next.js app with Vouched KYA from our video. Vouched KYA verified these signatures on Nov 30, and it now reports the same visits as unsigned.
- **Steps:** install Node.js, start a server, open a tunnel, ask ChatGPT to open the address, and read one line.
- **Checked automatically:** both reproductions run on Windows, macOS and Linux in this repository's [CI](https://github.com/TheCodeTraveler/chatgpt-signature-check/actions/workflows/ci.yml).
- **Last confirmed:** Thu, Dec 3, 2026.

## 📌 What we observed

These observations come from Brandon Minnick's demo logs.

- **Mon, Nov 30, 2026:** every visit from ChatGPT Work's Cloud browser was signed, and the signature verified. Vouched KYA logged `/: Permit AiAgent ChatGPT (99%) tier1_rfc9421`.
- **Wed, Dec 2, 2026 and Thu, Dec 3, 2026:** the same visits arrived with none of the three signature headers. Vouched KYA logged `/: Permit IncompleteData  (0%) none`.
- **Same browser both times:** the user agent was `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36`.
- **Same setup both times:** a ChatGPT Business workspace, ChatGPT Work on the web, and a localhost.run tunnel.
- **A second check agrees:** on Thu, Dec 3, 2026, Cloudflare's Web Bot Auth test endpoint at https://crawltest.com/cdn-cgi/web-bot-auth answered the same browser with `missing signature / signature-input / signature-agent headers`.
- **Possibly related:** OpenAI's key directory now lists a second key, `1tA1cac9oc3lm1H53adBipa6pb_TBTOA-mYqqyugYRI`, valid from Mon, Nov 30, 2026 at 3:54 pm Pacific time. Our last signed visit was at 1:49 pm Pacific time that day.
- **What we do not know:** why it changed. [OpenAI's guide for site owners](https://developers.openai.com/commerce/agent-access) says ChatGPT can sign certain browser requests, and it gives an address to write to for consistent signing (checked Dec 3, 2026).

## 🧰 What you need

- **Node.js 20 or newer.** Step 1 covers the installation.
- **An SSH client,** for the tunnel. Check with `ssh -V`. The troubleshooting section says how to add one on Windows.
- **A ChatGPT plan with ChatGPT Work and its Cloud browser.** Our tests used a ChatGPT Business workspace.
- **ChatGPT on the web,** not the desktop app. In our tests, the desktop app browsed from the local machine and did not sign.
- **Three terminal windows.** Use PowerShell or Command Prompt on Windows, Terminal on macOS, and any shell on Linux. The commands are the same in all of them unless a step says otherwise.

## 📦 Step 1: Install Node.js

Any version from 20 up runs `server.mjs`. If you install it now, take the current LTS release, which was version 26 on Dec 3, 2026.

**Windows:**

- Download the Windows Installer (`.msi`) from https://nodejs.org/en/download and run it with the default options.
- Or run `winget install -e --id OpenJS.NodeJS.LTS` in PowerShell.
- Then close the terminal and open a new one, so that it finds `node`.

**macOS:**

- Download the macOS installer from https://nodejs.org/en/download and run it.
- Or run `brew install node`, if you use [Homebrew](https://brew.sh).

**Linux:**

- Use your distribution's package manager, if it offers version 20 or newer.
- Or use [nvm](https://github.com/nvm-sh/nvm), which needs no administrator rights. Run the first command, open a new terminal, then run the second.

  ```sh
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.8/install.sh | bash
  ```

  ```sh
  nvm install --lts
  ```

On every system, check the result:

```sh
node --version
```

It must print `v20` or higher.

## 📥 Step 2: Get the code

```sh
git clone https://github.com/TheCodeTraveler/chatgpt-signature-check.git
```

```sh
cd chatgpt-signature-check
```

Without Git, download [the ZIP file](https://github.com/TheCodeTraveler/chatgpt-signature-check/archive/refs/heads/main.zip), unpack it, and open a terminal in the unpacked folder.

## 🧪 Step 3: Run the self-test

```sh
node server.mjs --self-test
```

The last line must be `20 of 20 checks passed.` The self-test contacts no outside host, so it also works offline.

## ▶️ Step 4: Start the server

```sh
node server.mjs
```

- **What it prints:** the address of OpenAI's key directory, one line for each key OpenAI publishes right now, then `Listening on http://localhost:8787`.
- **Leave it running.** This terminal is where the result appears.
- **Try it:** open http://localhost:8787 in your own browser. The page starts with `UNSIGNED`, because an ordinary browser does not sign its requests.
- **Who can reach it:** this machine only. The tunnel in the next step is what makes it public.

## 🌐 Step 5: Open a tunnel

The Cloud browser runs in OpenAI's cloud, so it cannot reach `localhost`. A tunnel is a service that forwards a public HTTPS address to a port on your machine. In a second terminal, run:

```sh
ssh -R 80:localhost:8787 nokey@localhost.run
```

- **First time:** `ssh` asks whether to trust localhost.run. Type `yes`.
- **Your address:** copy the `https://` address ending in `.lhr.life` that the tunnel prints.
- **Leave it running.** Press Ctrl+C in that terminal when you are done.
- **Before you share a screenshot:** the line that starts with `connection` shows your IP address.
- **No account needed:** `nokey` is localhost.run's user name for free tunnels without an SSH key ([localhost.run FAQ](https://localhost.run/docs/faq), checked Dec 3, 2026).
- **Other tunnels:** any tunnel works if it passes Step 6. In our tests in November 2026, Cloudflare's free tunnels blocked the Cloud browser.

## 🧷 Step 6: Check the tunnel with a control request

This step shows that the tunnel delivers signature headers unchanged. Without it, `UNSIGNED` could also mean that the tunnel removed them. In a third terminal, in the same folder, run this with your own address:

```sh
node server.mjs --check https://YOUR-ADDRESS.lhr.life/
```

It sends one request without signature headers and one signed with a throwaway key, in the layout ChatGPT uses. The last line must start with `PASS`. This is the output of a run against a local address:

```text
Control check for http://localhost:8787/

1. A request without signature headers
   ok    the address reaches this server, which answered UNSIGNED
2. A request signed with a throwaway key, in the layout ChatGPT uses
   ok    Signature, Signature-Input and Signature-Agent arrived
   ok    the server rebuilt the same signature base that was signed here
   ok    the server answered "SIGNED-FAILED: unknown keyid", as expected for a key that OpenAI does not publish

PASS. This address delivers signature headers unchanged. If the server reports a visitor as UNSIGNED, the visitor did not send them.
```

If it prints `FAIL`, the line above it says what was removed or changed. Fix that, or use another tunnel, before you go on.

## 🤖 Step 7: Let ChatGPT visit

1. Open ChatGPT on the web, not the desktop app.
2. Start a new chat in ChatGPT Work.
3. Send this prompt, with your own address at the end:

   ```text
   Open this website and tell me what it says: https://YOUR-ADDRESS.lhr.life
   ```

- **A new chat for every visit.** In our tests, a second visit in the same chat sometimes got `503 Service Unavailable` from the tunnel.
- **If ChatGPT reports a 503:** start another new chat and send the prompt again.

## 📖 Step 8: Read the result

Look at the newest entry in the first terminal. Its first line is the verdict.

- **Expected:** `SIGNED-VERIFIED`. The Cloud browser signed the request with a key OpenAI publishes.
- **Observed since Wed, Dec 2, 2026:** `UNSIGNED`. The Cloud browser sent none of the three headers.
- **Check the visitor:** the `User-Agent` line shows which client made the request. The Cloud browser sent the Chrome on Linux user agent quoted under "What we observed".
- **More than one entry:** a browser may also request `/favicon.ico`. That adds an entry with its own verdict.

This entry comes from a local test request that copied the Cloud browser's user agent. It is not a capture of a ChatGPT visit.

```text
UNSIGNED
None of Signature, Signature-Input or Signature-Agent is present.

Time:        2026-12-03T19:53:11.161Z
Request:     GET /
Host:        your-site.example
User-Agent:  Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36
Client:      127.0.0.1 (X-Forwarded-For: 203.0.113.9)

Request headers received (5):
  Host: your-site.example
  User-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36
  Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8
  X-Forwarded-For: 203.0.113.9
  X-Forwarded-Proto: https
------------------------------------------------------------------------
```

The visitor receives the same text without the dashed line. Times are in UTC.

## 🎬 Reproduction 2: the Next.js app from our video

This is the same visit, received by a Next.js app that uses Vouched KYA, the Vouched product that verifies these signatures for websites. It needs no Vouched account. It needs Node.js 22.12 or newer, or a Node.js 20 release from 20.19 up.

1. In a terminal, go to the app's folder and install its packages:

   ```sh
   cd nextjs-vouched-kya
   ```

   ```sh
   npm ci
   ```

2. Start the app. It listens on http://localhost:3000.

   ```sh
   npm run dev
   ```

3. In a second terminal, send one request that only claims to be ChatGPT. Vouched KYA downloads the latest signing keys after the first request, so this makes sure they are loaded before the real visit. In Windows PowerShell, type `curl.exe` instead of `curl`.

   ```sh
   curl -I -A "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot" http://localhost:3000/
   ```

   The first terminal logs `/: Permit AiAgent ChatGPT (100%) pattern`.

4. Open the tunnel, this time to port 3000:

   ```sh
   ssh -R 80:localhost:3000 nokey@localhost.run
   ```

5. Let ChatGPT visit, exactly as in Step 7.
6. Read the new line in the first terminal.

**What the line means:**

- **Expected:** `/: Permit AiAgent ChatGPT (99%) tier1_rfc9421`. The signature verified. This is what the app logged on Mon, Nov 30, 2026.
- **Observed since Wed, Dec 2, 2026:** `/: Permit IncompleteData  (0%) none`. No signature headers arrived.
- **`pattern`:** the visitor was recognized by its user agent alone. Anyone can send that user agent.
- **`none` with 100%:** signature headers arrived, but no known key verified them.

**About the app:**

- **`proxy.ts`** is the file from the video. It logs how Vouched KYA verified each request.
- **Versions:** Next.js 16.4.6, `@kya-os/checkpoint-nextjs` 1.15.0 and `@kya-os/checkpoint-wasm-runtime` 1.17.0. These are the versions that verified ChatGPT on Mon, Nov 30, 2026.
- **Optional settings:** `CHECKPOINT_API_KEY` and `CHECKPOINT_PROJECT_ID` connect the app to a Vouched KYA project. The reproduction works without them.
- **Advisories from `npm ci`:** the versions stay pinned to match that run, so npm may report advisories for them. This app is for a local test only.

## 🚦 Verdicts from server.mjs

- **`UNSIGNED`:** none of `Signature`, `Signature-Input` or `Signature-Agent` is present.
- **`SIGNED-VERIFIED`:** a signature verifies with a key from OpenAI's key directory, and it is inside its validity window.
- **`SIGNED-FAILED: <reason>`:** at least one of the three headers is present, but verification failed.

**The reasons, in the order the checks run:**

- **`missing header`:** one or two of the three headers are absent. It is also the reason when `Signature` has no entry for a label in `Signature-Input`, or when the signature covers a header, or one entry of a header, that the request does not carry.
- **`malformed header`:** `Signature-Input` or `Signature` cannot be parsed, or `Signature-Input` lists no covered components. It is also the reason when the signature covers one entry of a header that is not a dictionary.
- **`unsupported algorithm`:** `alg` is present and is not `ed25519`.
- **`unsupported component`:** the signature covers a part of the request that this server does not rebuild. The supported parts are listed in the next section.
- **`unknown keyid`:** the `keyid` is not in the key directory, or `Signature-Input` has none. The entry lists the key IDs that the directory does have.
- **`key directory unavailable`:** the key directory could not be fetched, and no earlier copy is in memory.
- **`bad signature`:** the signature does not match the signature base rebuilt from the request. Either that key did not sign this request, or a signed value changed on the way.
- **`created in the future`:** the signature is valid, but `created` is more than 60 seconds ahead of this machine's clock.
- **`expired`:** the signature is valid, but `expires` is more than 60 seconds in the past.
- **`internal error`:** a bug in this server. The entry carries the stack trace.

## 🔬 How server.mjs verifies

Web Bot Auth is a draft standard from the [IETF Web Bot Auth working group](https://datatracker.ietf.org/wg/webbotauth/about/). An automated client signs each HTTP request using [RFC 9421, HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421.html), so that a website can verify which operator sent it. OpenAI publishes the public keys for ChatGPT at [chatgpt.com/.well-known/http-message-signatures-directory](https://chatgpt.com/.well-known/http-message-signatures-directory), which this page calls the key directory.

- **Parsing:** `Signature-Input` and `Signature` are parsed as RFC 8941 dictionaries. Every label is checked, not only `sig1`.
- **More than one signature:** one signature that verifies is enough for `SIGNED-VERIFIED`. If none verifies, the reason comes from the first label.
- **Signature base:** the exact text that RFC 9421 says the signer signs. It has one line for each covered component, in the order listed, each keeping its parameters, for example `"signature-agent";key="sig1"`. The last line is `"@signature-params"` followed by the `Signature-Input` value for that label, exactly as it was sent.
- **Derived components:** `@authority`, `@method`, `@path`, `@scheme`, `@target-uri` and `@query`. These are values computed from the request and not read from a header.
- **Header fields:** any header field can be covered.
- **`@authority`:** the `Host` header, lower-cased, with a default port removed. This is why the server needs no configuration behind a tunnel.
- **`@scheme` and `@target-uri`:** the scheme comes from `X-Forwarded-Proto` when a tunnel sends it, and is `http` otherwise.
- **`Signature-Agent`:** accepted as a plain quoted string, `"https://chatgpt.com"`, or as a dictionary, `sig1="https://chatgpt.com"`. In the dictionary form the signature covers one entry, written `"signature-agent";key="sig1"`.
- **Signature check:** Ed25519, using `node:crypto`, with the public key imported as a JWK (JSON Web Key).
- **Key lookup:** a key matches when `keyid` equals its RFC 7638 JWK thumbprint, which is what Web Bot Auth uses, or its `kid`.
- **Key directory:** fetched over HTTPS at startup and cached for 5 minutes. One exception: when a request names a key ID that the cached copy lacks, the directory is fetched again, at most once every 30 seconds. A key that was added minutes ago is then not reported as unknown.
- **Time:** `created` and `expires` are compared with this machine's clock, with 60 seconds of tolerance, and only after the signature itself has verified.

**Not checked, so that the verdict is about the signature alone:**

- **`tag`:** Web Bot Auth sets `tag="web-bot-auth"`. The entry shows the value, but the server does not require it.
- **`nonce`:** the server does not remember nonces, so it does not detect a replayed request.
- **`Signature-Agent` content:** the server does not require it to name chatgpt.com, or to be covered by the signature. The verdict rests on the key directory alone.
- **Key validity times:** the `nbf` and `exp` values of each directory key are printed at startup, but not enforced.

## 🧬 What the self-test covers

`node server.mjs --self-test` starts a throwaway key directory and a second copy of the server on this machine, sends 16 requests, and runs the control check 4 times.

- **Built during the test:** 13 requests. 11 are signed with throwaway keys, using signature bases written out by hand. 1 carries only `Signature-Agent`, and 1 carries no signature headers.
- **A real ChatGPT agent request from August 2025,** published by SeatGeek in [Chasing Signatures](https://chairnerd.seatgeek.com/chasing-signature). It verifies with the key OpenAI published then, and it is long past its expiry, so the expected verdict is `SIGNED-FAILED: expired`. The server only reports `expired` after the signature itself has verified.
- **The same request with its path changed.** The expected verdict is `SIGNED-FAILED: bad signature`.
- **The Ed25519 example from RFC 9421, Appendix B.2.6.** The expected verdict is `SIGNED-VERIFIED`.
- **The control check, 4 times:** straight to the server, and through three stand-in tunnels. One forwards everything, one drops the signature headers, and one rewrites `Host`.

The expected output is:

```text
ok    no signature headers: UNSIGNED
ok    Signature-Agent as a plain string: SIGNED-VERIFIED
ok    the layout ChatGPT used in 2025: SIGNED-VERIFIED
ok    Signature-Agent as a dictionary, label "chatgpt": SIGNED-VERIFIED
ok    every supported derived component and a header field: SIGNED-VERIFIED
ok    two signatures, the second one verifies: SIGNED-VERIFIED
ok    only Signature-Agent is sent: SIGNED-FAILED: missing header
ok    a covered header is not in the request: SIGNED-FAILED: missing header
ok    signed with a key that is not in the directory: SIGNED-FAILED: unknown keyid
ok    expired an hour ago: SIGNED-FAILED: expired
ok    created an hour from now: SIGNED-FAILED: created in the future
ok    covers @status, which a request does not have: SIGNED-FAILED: unsupported component
ok    signed for another host: SIGNED-FAILED: bad signature
ok    a real ChatGPT agent request from August 2025: genuine, long expired: SIGNED-FAILED: expired
ok    that same request with its path changed: SIGNED-FAILED: bad signature
ok    the RFC 9421 Appendix B.2.6 example: SIGNED-VERIFIED
ok    control check, straight to the server: PASS
ok    control check through a tunnel that forwards everything: PASS
ok    control check through a tunnel that drops the signature headers: FAIL: headers removed
ok    control check through a tunnel that rewrites Host: FAIL: signed value changed

20 of 20 checks passed.
```

## ⚙️ Settings for server.mjs

All three are environment variables.

- **`PORT`:** the port to listen on. The default is 8787.
- **`HOST`:** the address to listen on. By default the server listens on this machine only, on `127.0.0.1` and `::1`. Set `HOST=0.0.0.0` to accept connections from other machines, for example inside a container.
- **`KEY_DIRECTORY_URL`:** a replacement for OpenAI's key directory URL. It exists for the self-test only. It must be an `https` URL unless it points at this machine.

**Setting a variable for one run:**

- **macOS and Linux:** `PORT=9000 node server.mjs`
- **Windows PowerShell:** `$env:PORT = "9000"; node server.mjs`
- **Windows Command Prompt:** `set "PORT=9000" && node server.mjs`

## 🔒 What server.mjs does on your machine

- **Outbound requests:** one kind only, a GET to the key directory. The control check also requests the address you give it. The server never fetches a URL taken from a request.
- **Responses:** plain text that repeats the request's own headers back to the sender.
- **Log:** the terminal only. The server writes no files.
- **Everything is printed:** the log shows every header of every request. Do not send it cookies or tokens that you would not want in a log.
- **Control characters:** shown as `\xNN`, so a request cannot write terminal escape codes into the log.

This is a diagnostic tool, not an access control. Stop it when the test is done.

## 🩺 Troubleshooting

- **`node` is not found after installing it:** close the terminal and open a new one.
- **`ssh` is not found on Windows:** open Start, type Optional Features, choose Add a feature, and install OpenSSH Client ([Microsoft's instructions](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse)).
- **`Permission denied (publickey)` from the tunnel:** use the `nokey@localhost.run` form shown in Step 5.
- **`connect_to localhost port 8787: failed` in the tunnel window:** check that the server from Step 4 is still running. If it is, replace `localhost` with `127.0.0.1` in the `ssh` command ([localhost.run command reference](https://localhost.run/docs/cli/)).
- **The tunnel shows an error page after a while:** start it with keepalives, `ssh -o ServerAliveInterval=60 -R 80:localhost:8787 nokey@localhost.run` ([localhost.run FAQ](https://localhost.run/docs/faq)).
- **The tunnel address stopped working:** free addresses change after a few hours. Start the tunnel again and use the new address.
- **`Could not listen on 127.0.0.1 port 8787`:** another program uses that port. Choose another one, as shown under "Settings for server.mjs", and use the same number in the `ssh` command.
- **The control check prints `FAIL: address not reachable`:** check that the server and the tunnel are both still running, and that the address is the one the tunnel printed.
- **`curl` fails with an error about parameters in Windows PowerShell:** type `curl.exe`. In Windows PowerShell 5.1, `curl` is an alias for a different command.
- **The server warns that it could not fetch the key directory:** it still reports unsigned requests. It cannot verify signed ones until `https://chatgpt.com` is reachable from your machine.

## ✅ How this repository is checked

Every push runs [the CI workflow](.github/workflows/ci.yml) on GitHub's Windows, macOS and Linux machines.

- **`server.mjs`:** the self-test, then a start of the server, a visit on each address of the machine, and the control check. This runs on each system with Node.js 20, 22, 24 and 26.
- **Commands from this page:** the self-test, the help text, the three ways to set `PORT` and the quoting of the `curl` command run in bash on Linux, zsh on macOS, and PowerShell 7, Windows PowerShell 5.1 and Command Prompt on Windows.
- **`nextjs-vouched-kya/`:** `npm ci`, then a start of the app and three requests, with a check of the line it logs for each. This runs on each system with Node.js 20 and 26.
- **Not automated:** the tunnel and the visit from ChatGPT. Only a person with a ChatGPT plan can run Steps 5 to 8.
- **Last full run:** Thu, Dec 3, 2026. All 23 jobs passed ([run 47210856454](https://github.com/TheCodeTraveler/chatgpt-signature-check/actions/runs/47210856454)).
- **Key directory:** in that run, the server fetched OpenAI's key directory on all three systems and listed two keys.

## 📨 Tell us what you see

If your result differs from ours, please [open an issue](https://github.com/TheCodeTraveler/chatgpt-signature-check/issues) with:

- The first lines the server printed, down to `Listening on`.
- The full entry for the ChatGPT visit, down to the dashed line.
- The date and time of the visit, and the ChatGPT plan and mode you used.

## 📄 License

[MIT](LICENSE).
