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

After trying the first version, which had a part of its own on the Steam card, a second sign-in and a list to choose from:
"não entendi. Por que tem um botão familia steam? não quero isso. Quero conectar uma unica vez. em um unico lugar.
Sem distinção de familia steam. [...] Puxar os jogos. So quero uma tagzinha nos jogos dizendo que vem da familia".
Decisions 2, 5, 8 and 9 are as rewritten for that, the same day.

On 31 Dec 2026, asked whether the site could hold the sign-in, so as not to sign in again on each device, the owner
chose this instead: "Só pede login se a lista da família ficar mais de 7 dias sem ser lida" (decision 9).

## Decisions

1. **Save State for Windows reads the list, on the person's own computer.** A browser can't: Steam's pages don't
   answer another site's. The daily sync can't either, as the server holds nothing to ask with.
2. **One sign-in, the one that links Steam.** "Sign in through Steam" opens Steam's own page in the app's window, as
   linking always has. Signing in there leaves Steam's cookies in the window, as in any browser. Back on Save State's page, the
   app takes them out of the window and keeps the sign-in they hold, if it is the linked account's; another's is
   dropped. The password, the QR code and Steam Guard are between the person and Steam.
3. **The sign-in never leaves that computer.** The long one is in Windows' Credential Manager, which encrypts it for
   that Windows account, as Real-Debrid's is; the day's is asked for again when needed and held in memory. No page,
   log or server is given either. A page can ask whether the linked account is signed in here, and for the games.
4. **The server is sent each game's Steam app and name, and nothing else:** not who in the family owns it, and no
   one's name or id but the account linked already. Only that account's list is taken: the server refuses a list for an
   account other than the one linked.
5. **The family's games are part of the sync.** The app sends the list as a sync starts; its steps match them to IGDB
   by the ladder of ADR 003, after what is owned and wished for, and put them on the shelf as **Unsorted**, with no copy.
   Such a game is not owned, can be wished for, and counts in nothing that counts what I own. One already on the
   shelf is left as it is. One taken off the shelf is remembered, and never put back. The card counts them with the
   rest: there is no part, list or button for the family.
6. **"Steam family" is worked out, never stored as a tag.** A game wears it while the family's list has it and it has
   no copy. So buying it takes it off, and so does the family no longer sharing it, with nothing to clean up, and a tag
   a person typed, "family" even, is theirs and apart. `is:family` finds these games. On covers it is a mark, two
   people (31 Dec 2026): the word on every box was heavy and covered the private lock on a phone, and store logos are not used. Where
   there is a line for words, they are there. Such a game's box stands in PC's case, as it is played on Steam.
7. **Only a whole answer takes the tag off:** a list read to its end, or Steam saying the account is in no
   family. Steam not answering and a sign-in that ended change nothing.
8. **Reading again:** with every sync pressed in the app, and once a day by itself while the app is open, for a link that
   syncs daily. It opens no window and raises no alarm. The server's own daily sync goes on adding what is left of the last list.
9. **One computer signed in is enough.** The list it reads is kept with the account, for every device. A computer with
   no sign-in asks for one only when the list was never read, as when Steam was linked in a browser, or when no computer
   read it for over seven days: a few words on the linked card, with the same "Sign in through Steam". It says nothing
   in a browser, nor to an account Steam said is in no family.
10. **Leaving:** disconnecting Steam deletes the list and, in the app, the sign-in; the tag goes with them and the games
    stay. Disconnected elsewhere, the sign-in goes the next time the app shows the card.
11. **Another account is refused, not swapped in.** Signing in through Steam again with an account other than the one
    linked changes nothing and says so; disconnecting comes first.

## What it stores

Migration 0042, additive: `family_items` (the account, the Steam app, its name, the IGDB game it was matched to, the
entry it was put on, when it was last looked for) and `platform_links.family_read_at`. Migration 0043, additive too:
`placed_at`, since when a game was on the shelf, and `gone_at`, when the family stopped sharing one that was. Four
columns that only the list to choose from read (`name`, `year`, `cover`, `adult`) are unused: a later
migration drops them, as the version live during a deploy still reads them.

The library's file carries the mark as one bit of a game's flags, and its version goes up only when a mark changes.

## Consequences

- A family can share hundreds of games, and the first sync puts them all in Unsorted.
- Someone who linked Steam in a browser signs in once more, in the app, on one computer. No sign-in made in a browser
  reaches it.
- With the signed-in computer off, new family games wait: up to seven days unsaid, then another computer's card asks.
- Steam documents neither the family service nor how its pages renew a sign-in. If either changes, the shelf keeps
  what it had. The code that knows their addresses is `desktop/src/steam_family.rs` alone, and their cookies
  `desktop/src/steam_cookies.rs`.
- The list is as old as the last time the app read it. A browser's sync works from that one.
- It takes a release of the app. An older one syncs as a browser does.
- Tests use made-up tokens, accounts and games. A real sign-in can only be tried by a person with a Steam family.

## Not chosen

- **A part of the card for the family, with its own sign-in in a second window, and a list to choose from.** Built first, and
  turned down by the owner: one more thing to connect, for games that should simply come.

- **Sending the token to the server,** so the daily sync could read the list. A leak of ours would then open people's Steam
  accounts. Weighed again on 31 Dec 2026: it would save one sign-in, which decision 9 saves without it.
- **Pasting a token or a web API key by hand.** It teaches people to hand over what they should never hand over.
- **Reading the Steam client's own files.** They hold its sign-in; Save State stays out of them.
- **A copy on the shelf marked as borrowed.** Copies are what I own: hours, stores, 3D cases and every count read them so.
- **A real tag, added to the game.** It would mix with typed ones, and need taking away on every buy and every change
  in the family.
