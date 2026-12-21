# Your account

Your account is who you are to your friends: your identity, your friends and their trust levels,
your groups, your chats and your devices. Beluga keeps it on your Mac. You can also save it to a
file, sign out of it, and sign in with it on any Mac, PC or Linux computer that runs Beluga.

Everything here is in **Settings › Account**.

## Save your account

1. Open **Settings › Account**.
2. Click **Save My Account…**.
3. If you want, type a passphrase. Beluga shows how strong it is.
4. Pick where the file goes. It ends in `.beluga-account`.

Save it again after you add friends or devices, so the file has them too. Settings › Account says
when you last saved it.

> **The file is your key.** There is no password on your account. Anyone who has the file can be
> you. Without a passphrase, anyone with Beluga can open it. With a passphrase, they also need the
> passphrase. Keep the file somewhere safe, and choose a passphrase when the file goes to a place
> other people can reach.

## Sign out, and sign in again

**Settings › Account › ••• › Sign Out…** stops everything that is you on the network on this Mac.
Your projects, worktrees and running work stay. So does the account: Beluga keeps it on this Mac,
and nothing of it is deleted.

Signed out, Beluga shows **Signed out**, with each account kept on this Mac:

- **Sign In** brings one back as it was: friends, trust levels, groups, chats and devices.
- **Sign In with a File…** opens an account file. A file with a passphrase asks for it.
- **I Already Use Beluga** adds this computer to your devices, as on the welcome. It makes no new
  account.
- **Start a New Account** makes a new identity on this Mac. Your other accounts stay kept.

## Several accounts on one Mac

**Settings › Account › Accounts on this computer** lists the other accounts kept here. **Switch**
signs out of the one you use and into the other, without a restart. **Forget This Account…**
deletes a kept account from this Mac. Save it to a file first if you want it again later.

## Add another Mac or PC

The easiest way needs no file and no password.

1. Install Beluga on the new computer and open it.
2. On the welcome, click **I Already Use Beluga**. It shows a code.
3. Open Beluga on a Mac or PC you already use, on the same Wi-Fi. It asks **Add “name”?** by
   itself. Click **Add…**.
4. Look at the new computer's screen, and pick the same four pictures.
5. On the new computer, click **Allow**.

Not on the same Wi-Fi? In step 3, open **Settings › Your Computers › Add a Computer…** on the Mac or
PC you already use, and type the code the new one shows. Or the other way round: click **Show a Code
Here Instead** there, then **Type a Code** on the new computer, and type that code.

The new computer joins as one more of your devices, with your account. It doesn't start an account
of its own.

## Sign in on another device

You can also sign in with your account file on a new Mac or PC: on the welcome, click **I Already
Use Beluga › Use an Account File**. If your account already runs on another device of
yours, the new one doesn't become a second you. It joins as one more of your devices, and your
account stays where it runs. The new device says so:
"This Mac is one more device of yours. Your account stays on Studio, and this one shows it from there."

If nothing else runs your account, the new device runs it.

## From a terminal

| Command | What it does |
| --- | --- |
| `beluga account` | Who is signed in here, and the accounts kept here |
| `beluga account save <file>` | Save your account (add `--passphrase` to choose one) |
| `beluga account sign-out` | Sign out; the account stays kept here |
| `beluga account sign-in <name>` | Sign in to an account kept here |
| `beluga account sign-in --file <file>` | Sign in with an account file |
| `beluga account switch <name>` | Sign out of this account and into another |

## See also

- [Your computers](../machines.md): your other Macs and PCs, copies, and work another device asked for.
- [Security](../security.md#your-account-and-your-devices): how the account file and your devices are protected.
