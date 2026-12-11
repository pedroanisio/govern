# remote extension

One of the [govern extensions](../README.md).

Command: `govern remote` (`pair`, `requests`, `confirm`, `refuse`, `link`, `devices`, `revoke`, `serve`). Document: [REMOTE.md](../../docs/REMOTE.md).

It pairs the owner's phone, lists and revokes the paired devices, and serves the remote API. Pairing and revoking run only from
the owner's own terminal. Enable it with `govern ext enable remote`.

- [index.ts](index.ts): the command and the desk line (the paired devices).
- [manpage.ts](manpage.ts): the SYNOPSIS, OPTIONS and DESCRIPTION text `govern help remote` prints.
- It loads `ext/remote/remote.ts`, `ext/remote/remote-view.ts`, `ext/remote/remote-pair.ts` and `ext/remote/qr.ts`. Lane artifacts (`govern artifact`) are lane
  evidence and stay in the core: their error classes are in `lib/http-errors.ts`, which the remote server shares.
