# Beluga mailbox

A Cloudflare Worker that holds sealed frames for friends who are never online at the same time
(BLG-272). A computer posts a frame here when a friend's computer hasn't acknowledged it for a while
(settings `mailboxAfterMin`, default 2), or at once when you quit; the friend's computer takes its mail when it starts, wakes, and
every few minutes while some friend is offline. Frames are sealed to the recipient's box key and
signed by the sender: the Worker sees who wrote to whom, when and how much, never what.

The rules live in `src/net/mailbox/handler.ts` (tested in `tests/team/mailbox.test.ts`); this
package only stores rows in a SQLite-backed Durable Object per mailbox, kept 7 days.

```console
$ cd packages/mailbox
$ npx wrangler login
$ npx wrangler deploy
```

Then set its URL as `DEFAULT_MAILBOX_URL` in `src/net/mesh/mailbox.ts`, or per computer:
`"mailbox": "https://…workers.dev"` in `~/.beluga/settings.json` (or `BELUGA_MAILBOX`; `"off"` turns it off).

## TURN for calls (BLG-1232)

When two computers can't reach each other directly (Cloudflare WARP or another VPN, a strict NAT,
blocked UDP), a call's sound goes through Cloudflare Realtime TURN. This Worker hands each Beluga
short-lived credentials for it at `POST /v1/ice` (`src/net/mailbox/ice.ts`): the ask is signed by
the Beluga's identity key, rate-limited per Beluga and per address, and the credentials last a day.

To turn it on:

1. In the Cloudflare dashboard, open Realtime › TURN Server and create a TURN key.
2. Save its id and API token as this Worker's secrets, `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`
   (`npx wrangler secret put <NAME>`, then paste the value).
3. Deploy again.

Without them, `/v1/ice` answers 503 and calls use STUN only, as before.

Fits the Workers Free plan for a group of friends: 100,000 requests a day. Each computer checks every
3 minutes only while a friend is offline (at most ~500 checks a day), plus one request per frame
that had to wait.
