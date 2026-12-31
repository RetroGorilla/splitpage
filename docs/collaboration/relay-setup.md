# Set up a Splitpage relay

## Who can read hosted scripts

Whoever runs the relay can read the scripts stored on it. Any tunnel provider
in front of the relay can read scripts as they pass through the tunnel.
Shared scripts have no end-to-end encryption. Relay backups are readable
unless you encrypt them.

## Build and run

These are the current instructions for a new relay. Any host that runs a
container with one persistent volume and serves HTTPS works. The names
`splitpage-relay` and `splitpage-relay-data` are only examples. If this host
still has the retired single-token relay of November 2026, which used the same
two names, pick different ones and leave the old container and volume alone.

From the Splitpage checkout, build the image with Docker.

```sh
docker build -f collab-server/Dockerfile -t splitpage-relay .
docker volume create splitpage-relay-data
```

Create a private environment file called `relay.env`. Set the public HTTPS
origin and a deployment identifier. Supply your own randomly generated
management secret through your secret store. Keep the environment file and
secret out of version control.

```dotenv
SPLITPAGE_ALLOWED_ORIGINS=https://relay.example.com,splitpage://app
SPLITPAGE_DEPLOYMENT_ID=example-deployment
```

Put `SPLITPAGE_MANAGEMENT_SECRET` in the private environment file before
running Docker. Use the image’s data directory as the
persistent volume mount.

```sh
data_dir=$(docker run --rm --entrypoint printenv splitpage-relay SPLITPAGE_DATA_DIR)
docker run -d --name splitpage-relay --env-file relay.env \
  --mount "type=volume,source=splitpage-relay-data,target=$data_dir" \
  --publish 127.0.0.1:8080:8080 splitpage-relay
```

Point a TLS reverse proxy or tunnel at loopback port 8080. Keep the backend
port private. Serve the relay’s HTTPS routes and forward WebSocket upgrades
on the same public origin so clients can connect over `wss:`. Preserve the
request’s `Origin` header and the response’s `Splitpage-Deployment` header.
Keep authentication headers and request bodies out of logs. If the tunnel
runs in Docker, use a private container network to reach the relay instead
of publishing its port.

In the desktop app, open **Settings ▸ Collaboration ▸ Set up relay…**. Enter
the public HTTPS address and management secret, then choose **Test
connection**. The default Docker image serves the release browser shell, so
invitation links open in a browser at the relay's public HTTPS address. The
relay address must use HTTPS.

## Settings

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `SPLITPAGE_DATA_DIR` | Provided by the image | Required. Writable directory for the database, pictures and backups. |
| `SPLITPAGE_APP_DIR` | Provided by the image | Directory containing the browser shell. If unset, the relay serves no shell. |
| `SPLITPAGE_PORT` | `8080` | HTTP and WebSocket listening port. Use `0` for an automatically assigned test port. |
| `SPLITPAGE_ALLOWED_ORIGINS` | Required | Comma-separated exact origins, including the browser origin and `splitpage://app` for desktop. Include scheme and any explicit port. Leave out paths, trailing slashes and wildcards. |
| `SPLITPAGE_DEPLOYMENT_ID` | Unset | Required for clients to identify the deployment. Use 1–64 ASCII letters, digits, underscores or hyphens. Keep it stable through updates. Give independent relays distinct IDs. |
| `SPLITPAGE_MANAGEMENT_SECRET` | Unset | Enables owner management, script creation and private status. Supply a high-entropy secret. |
| `SPLITPAGE_STORE_DEBOUNCE_MS` | `2000` | Delay before persisting updates after editing pauses. |
| `SPLITPAGE_STORE_MAX_DEBOUNCE_MS` | `10000` | Maximum persistence delay while edits continue. At least the debounce. |
| `SPLITPAGE_MAX_CONNECTIONS` | `64` | Concurrent connection limit across the relay. |
| `SPLITPAGE_MAX_CONNECTIONS_PER_INVITATION` | `8` | Concurrent connections per invitation other than a guest invitation. |
| `SPLITPAGE_MAX_CONNECTIONS_PER_GUEST_INVITATION` | `24` | Concurrent connections sharing a guest invitation. |
| `SPLITPAGE_MAX_MESSAGES_PER_SECOND` | `60` | WebSocket message rate limit per connection. |
| `SPLITPAGE_MAX_UPLOADS_IN_FLIGHT` | `4` | Concurrent picture uploads. Range 1–4. |
| `SPLITPAGE_BACKUP_KEEP` | `7` | Number of recent verified backups to retain locally. |
| `SPLITPAGE_PURGE_DELETED_AFTER_DAYS` | `0` (off) | A positive whole number opts in to purging scripts deleted more than that many days ago, at startup and daily. |

## Inspect relay storage

Run the owner command from the `collab-server` directory with Node 24.22.1
and `SPLITPAGE_MANAGEMENT_SECRET` in its environment. The command takes the
HTTPS origin.

```sh
node owner-command.ts https://relay.example.com status
node owner-command.ts https://relay.example.com inventory
node owner-command.ts https://relay.example.com scripts
```

These commands are read-only.

- `status` prints the management-only `/api/status` report. It includes
  storage, disk use, growth, memory, transfer sizes and the storage inventory.
  It warns when the volume is at least 70% full, under 30 days of space remain,
  or a transfer or live script reaches 75% of the relay’s 32 MiB
  single-transfer limit. Slower connections can run out of time on smaller
  transfers.
- `inventory` prints just the storage inventory. It shows stored payloads and
  picture bytes by script, plus how many bytes are reclaimable. The relay-wide
  estimate includes orphaned picture files and counts a picture shared only
  by deleted scripts once. For each deleted script, the estimate includes its
  payload bytes and any picture files exclusive to it. Pictures still used
  by active or pending scripts stay in use. On-disk database, write-ahead log
  and backup sizes are reported separately under capacity in `status`.
- `scripts` lists script IDs, their matching hashed keys in the reports, and
  available storage figures, including growth since the relay started.

The inventory's `ownerUsage` groups pending and active scripts under `live`
and deleted scripts with retained data or credentials under `deleted`.
Scripts without an owner account appear under `unclaimed`. Owner keys are
stable 16-character lowercase hexadecimal hashes. History includes snapshots
and marker names. Legacy version payloads are reported separately. Picture
bytes are attributed to each referencing script, including across accounts.
Use the relay-wide picture total for physical volume use, where each file
counts once.

## Create accounts

A relay account lets a person sign in on each of their devices. Script owners
can add accounts as Editors or Viewers in **Sharing & people**, and accounts
with a hosting grant can share scripts.

```sh
node owner-command.ts https://relay.example.com account-create "Example Writer"
node owner-command.ts https://relay.example.com account-enrolment example-account
node owner-command.ts https://relay.example.com account-devices example-account
node owner-command.ts https://relay.example.com account-revoke-device example-account example-device
node owner-command.ts https://relay.example.com account-disable example-account
```

`account-create` takes the display name and prints the new account ID. Use it
with the other commands. `account-enrolment` prints a one-time enrolment code,
its expiry time and a link. Give the link or code privately to the person, who
enters it in **Settings ▸ Collaboration**, under **Relay account**, and chooses
**Enrol this device**. Each device needs its own code. `account-devices` lists
the devices enrolled in an account, and `account-revoke-device` stops one from
working. `account-disable` turns the account off and revokes its unused
enrolment codes and its script access. `account-enable` turns it back on.

A signed-in device can list its account's scripts with a `GET` request to
`/api/accounts/<account-id>/scripts`. The list holds each active script the
account owns or is a member of: its ID, title, access level and the time of
its last saved edit. The relay reads the titles from the stored scripts. The
management secret cannot read this list.

Exchanging a link, a password or an approved request for an account credential
makes the account a member at that access level. A later **Reset link** or
password change keeps members in. The owner removes one by name in **Sharing &
people**. A member leaves with a `DELETE` request to
`/api/accounts/<account-id>/scripts/<script-id>`, which ends the access of all
the account's devices. The owner gets a 409 response instead. Someone who left
can become a member again with a working link. After the owner removes a member,
a working link still opens the script, but does not make that account a member
again. Reset the link to end that access too, or add the member back by name.

## Grant account hosting

A hosting grant lets a relay account create shared scripts, including from a
browser signed in to that account.

```sh
node owner-command.ts https://relay.example.com accounts
node owner-command.ts https://relay.example.com account-host example-account 10
node owner-command.ts https://relay.example.com account-unhost example-account
```

`accounts` lists account IDs, their current hosting grants (`canHost` and
`maxScripts`), and the matching hashed keys from the inventory. Use
`account-host <account-id> <max-scripts>` to allow creation with a
nonnegative whole-number cap. Run it again to change the cap. Pending and
active scripts count toward the cap. A cap of zero blocks new scripts. Lowering
the cap or running `account-unhost <account-id>` leaves the account's existing
scripts usable. Both commands print nothing when they succeed.

To see how much of its cap an account uses, find its `key` in `accounts`,
then find the same key under `ownerUsage.accounts` in `status` or `inventory`.
Its `live.scriptCount` is the number of scripts that count toward the cap. The
other `live` and `deleted` fields give that account's storage in bytes.

A browser signed in to an account with a hosting grant shows **Share this
script…**, and its owner can then set or remove the link password, allow
version naming, reset the link and stop sharing. The relay answers those
browser requests only from origins listed in `SPLITPAGE_ALLOWED_ORIGINS`. When
the relay serves the browser app itself, the relay's own origin in that list is
enough. When browser owners open Splitpage from a different address, add that
address's origin too. Otherwise the browser cannot confirm the grant and does
not offer sharing.

An account can claim a script that has no owner account by posting
`{"proof":"<owner-credential>"}` with a device bearer to
`/api/scripts/<script-id>/account-claim`. The claim needs an active owner
credential for that script, a hosting grant and a free slot under the cap.
A successful claim makes the account the script's owner and returns an owner
credential for the claiming device. Every owner credential without an account
stops working and its connections close. Guest links keep working. A refused
claim changes nothing. Once a script has an owner account, `issue` refuses
`owner`. In the app, the owner makes this request with **Claim ownership** in
**Sharing & people**.

## Transfer ownership

The owner of a script with an owner account can offer it to another active
account on the relay. The recipient accepts or declines from any device
enrolled in their account. The app does this in **Sharing & people**.

- A script has at most one pending offer. A new offer replaces it.
- An offer expires 7 days after it is made.
- Accepting needs a hosting grant for the recipient with a free slot under
  its cap, checked when they accept. Without one, the relay refuses and the
  offer stays pending until it expires. Grant hosting or raise the cap with
  `account-host` if the recipient needs it.
- On acceptance, the recipient becomes the owner and the former owner becomes
  an Editor member. Owner credentials and both accounts' existing credentials
  for that script stop working, and their connections close. Guest and viewer
  links keep working. The former owner's app gets an Editor credential through
  its account.
- Deleting a script withdraws its pending offer.

The owner command has no transfer command. With the management secret as the
bearer, `/api/scripts/<script-id>/transfer-offer` reads the script's latest
offer (`GET`), makes one (`PUT` with `{"accountId":"<account-id>"}`) or
cancels the pending one (`DELETE`).

The owner can let account Editors restore versions with **Editors can restore
versions**. It is off by default and separate from version naming. Only
Editors whose credential comes from their account may restore; invitation
links and link passwords never can. A restore by an account credential is
recorded under the account's display name.

## Manage invitations

Use the same owner command and environment to manage invitations.

```sh
node owner-command.ts https://relay.example.com list example-script
node owner-command.ts https://relay.example.com issue example-script guest "Example invitation"
node owner-command.ts https://relay.example.com issue example-script viewer "Read-only invitation"
node owner-command.ts https://relay.example.com reset example-script
node owner-command.ts https://relay.example.com revoke example-invitation
```

`list` lists a script’s invitations. Use `issue` with `guest` for an editor
link, `viewer` for a read-only link or `owner` for an owner credential. Viewer
links require an app version that supports Viewer access. `reset` revokes
existing guest links and issues a new one. `revoke` takes the invitation ID
from `list`. `delete <script-id>` stops sharing and marks the script for
possible later purge. The output of `issue` and `reset` grants access.
Share it privately with the intended recipient.

Revoking a guest device stops that device credential from working. Anyone with the
active guest link and password can join again. To withdraw guest access, use
**Reset link** in Splitpage or `reset` in the CLI, then share the new link only
with the intended recipients.

When a returning copy needs a replacement credential, the app posts
`{"password":null}` to the existing `/api/scripts/<script-id>/password-exchange`
endpoint to check that the stored guest link is still active. The app offers a
retry after temporary failures. For a protected link, **Re-enter password** uses
the successful check to open the password prompt. The relay checks the link again
when the guest submits the password.

You can update the app before updating the relay. Until the relay is updated,
guests who hit the device limit see the generic “Too many password attempts”
message.

## Purge deleted scripts

```sh
node owner-command.ts https://relay.example.com purge example-script --dry-run
node owner-command.ts https://relay.example.com purge --older-than 30 --dry-run
```

Remove `--dry-run` to apply the purge. The report lists the selected script IDs
and the bytes of document heads, history payloads and marker names, updates,
and picture files that the purge can reclaim. SQLite can reuse the freed space
within its database file. Pictures shared by several selected scripts count
once, and any picture still referenced by a script outside the selection is kept.
The report includes orphaned picture files the purge can also remove. If a picture
file could not be removed after the database transaction committed, retry the purge
to remove the orphan. A restart during a backup defers orphan cleanup until the
next purge or startup sweep.

The relay keeps a tombstone for each deleted script, so its ID cannot be reused.
Scripts deleted before the storage upgrade start their retention period at the
upgrade. Existing backups and off-machine archives keep their copies until they
rotate out or are removed separately.

## Upgrade the relay

Storage version 19 records the members an owner removes, so a working link
does not make them members again. Members removed before the upgrade are not
recorded.

Storage version 18 keeps the current guest link of each script in readable
form, so Editors can use **Copy link**. Scripts shared before the upgrade keep
their link, and Editors can copy it once the owner's app has opened the
**Shared** menu. Until the relay is upgraded, Editors who choose **Copy link**
are told to ask the owner.

Storage version 17 added ownership offers and the restore switch.

When a relay starts on storage from an earlier version, it first makes a verified backup
under `backups` in the data directory, then upgrades the storage. If the
backup fails, the relay does not start.

An older relay cannot open the upgraded storage. It stops at startup with
“Relay database has an unrecognized identity or schema.” To go back to an
older relay, restore the backup taken before the upgrade with that older
image, as in [Back up and rehearse a restore](#back-up-and-rehearse-a-restore).
The restore revokes all invitations. Copy the pre-upgrade backup off the relay
host before later backups rotate it out.

## Back up and rehearse a restore

1. While the relay is running, run
   `docker exec splitpage-relay node backup-command.ts`. The command verifies
   the database and referenced pictures and prints the archive name. The
   archive sits under `backups` in the data directory.
2. Copy the entire archive directory off the relay host. Use the printed
   name in place of `<archive-name>` in
   `docker cp "splitpage-relay:$data_dir/backups/<archive-name>" .`.
   Keep the database and its picture files together. Restrict access to the
   backup as you would the live script data. It contains the active guest
   links, and a link without a password lets anyone join.
3. On an isolated host, mount the copied archive and a writable recovery volume
   into a container using the same image. Run
   `node restore-command.ts <backup-directory> <new-data-directory>` in that
   container. The destination must be a new directory with an existing writable
   parent. Make the archive readable by the account running the image.
   The command verifies the restored data and revokes all invitations. It
   also cancels pending ownership offers; offers already decided are kept.
4. Start a separate relay with `SPLITPAGE_DATA_DIR` pointing at the restored
   directory. Use a private test origin and a distinct deployment ID for the
   drill. List scripts, issue a fresh invitation and confirm from a separate
   device or browser profile that the script, pictures and version history
   open. Confirm a pre-restore invitation is refused.
5. For a real recovery, keep the recovered relay on its original deployment ID.
   Give collaborators fresh invitations before they reconnect.
