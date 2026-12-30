# ADR 015: A Steam family's games, read by Save State for Windows

- **Status:** accepted, 29 Dec 2026
- **Date:** 29 Dec 2026
- **Decides:** how the games a Steam family shares reach a shelf, where the sign-in this takes is kept, and how
  such a game is marked. It adds to [ADR 003](003-platform-sync.md) and [ADR 005](005-desktop-app.md).

## Context

The owner, on 29 Dec 2026: "we need to import our steam wishlist too in save state and family library". The
wishlist answers to our own key. The family library does not: `IFamilyGroupsService` answers 401 to it, and gives a
family's games only to the token of a person signed in to it. Linking Steam (OpenID) proves whose account it is and
gives no token.

Other apps read it because the person signs in to Steam inside them, or gives them a session. That token can do
nearly all the person can do on Steam's site: it is worth far more than a list of games.

The owner's answers: "Yeah build it with encryption", and "Don't forget that family games need a family tag".

## Decisions

1. **Save State for Windows reads the list, on the person's own computer.** A browser can't: Steam's pages don't
   answer another site's. The daily sync can't either, as the server holds nothing to ask with.
2. **The person signs in on Steam's own page,** in a window of its own, private, that opens nothing but Steam's
   addresses. The password, the QR code and Steam Guard are between them and Steam: nothing reads what is typed. The
   window's title says whose page it is, as it has no address bar. It closes by itself once Steam says they are in.
3. **The sign-in never leaves that computer.** The long one is in Windows' Credential Manager, which encrypts it for
   that Windows account, as Real-Debrid's is; the day's is asked for again when needed and held in memory. No page,
   log or server is given either. A page can ask whether someone is signed in, and for the games.
4. **The server is sent each game's Steam app and name, and nothing else:** not who in the family owns it, and no
   one's name or id but the account linked already. Only that account's list is taken: another's sign-in is
   dropped, and the server refuses a list for an account other than the one linked.
5. **Nothing goes on the shelf by itself.** A family can share hundreds of games. The list is kept, matched to IGDB by the
   ladder of ADR 003, and offered to choose from, in the app or in a browser. A game chosen goes on as **Unsorted**,
   with no copy: it is not owned, can be wished for, and counts in nothing that counts what I own.
6. **"Steam family" is worked out, never stored as a tag.** A game wears it while the family's list has it and it has
   no copy. So buying it takes it off, and so does the family no longer sharing it, with nothing to clean up, and a tag
   a person typed, "family" even, is theirs and apart. `is:family` finds these games.
7. **Only a whole answer takes the tag off:** a list read to its end, or Steam saying the account is in no
   family. Steam not answering, a sign-in that ended and another account's change nothing.
8. **Reading again:** by a press, and by itself when Settings' Platforms page is open in the app, someone is signed in
   and the last reading is over a day old. That one opens no window and raises no alarm.
9. **Leaving:** Sign out on this computer deletes the sign-in and keeps the list. Disconnecting Steam deletes both,
   and the tag goes with them; the games stay.

## What it stores

Migration 0042, additive: `family_items` (the account, the Steam app, its name, the IGDB game it was matched to, the
entry it was put on, when it was last looked for) and `platform_links.family_read_at`.

The library's file carries the mark as one bit of a game's flags, and its version goes up only when a mark changes.

## Consequences

- The person signs in to Steam twice: once to link, once here. The card says why before asking.
- Steam documents neither the family service nor how its pages renew a sign-in. If either changes, the card says Steam didn't
  answer and the shelf keeps what it had. The code that knows their addresses is `desktop/src/steam_family.rs` alone.
- The list is as old as the last time the app read it, and the card says when.
- It takes a release of the app. An older one shows this part of the card as a
  browser does once the list has been read elsewhere, and nothing until then.
- Tests use made-up tokens, accounts and games. A real sign-in can only be tried by a person with a Steam family.

## Not chosen

- **Sending the token to the server,** so the daily sync could read the list. A leak of ours would then open people's Steam
  accounts.
- **Pasting a token or a web API key by hand.** It teaches people to hand over what they should never hand over.
- **Reading the Steam client's own files.** They hold its sign-in; Save State stays out of them.
- **A copy on the shelf marked as borrowed.** Copies are what I own: hours, stores, 3D cases and every count read them so.
- **A real tag, added to the game.** It would mix with typed ones, and need taking away on every buy and every change
  in the family.
