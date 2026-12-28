# ADR 013: Save State for Steam on one's account

- **Status:** accepted, 26 Dec 2026
- **Date:** 26 Dec 2026
- **Decides:** how a computer's Steam plugin is let into an account, and how scores stay the same in both.

## Context

The owner wants a score given in Steam to show in Save State and the other way around, with Save State as the
source of truth ([ADR 012](012-steam-plugin-here.md)). Hidden games and statuses come after, over the same
connection.

The plugin runs inside Steam. It has no address to send someone back to, its pages are Steam's, and a password
typed there would pass through code anyone can change. The account it reaches holds private games and notes.

## Decisions

1. **A code, allowed on the site.** The plugin asks for a code (`POST /api/v1/steam/connect`), shows it, and
   opens `/connect` in the person's own browser with it. Signed in there, they see the computer's name and the
   code, are told to allow only what they started themselves, and answer. The plugin, asking again with a secret
   that never left the computer, is handed a key once. This is how a television signs in
   ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)). A code is eight consonants, lasts ten minutes and takes
   one answer; one account may look at thirty an hour, and one internet address may ask for thirty.
2. **A key for each computer, for what its account said yes to.** 256 random bits, kept here only as their hash
   (`steam_connections`). It opens `/api/v1/steam/…` and nothing else: never the account, the library or a note.
   Scores always; private games only when the computer asked for them and `/connect` said so
   (`private_games`), so one connected before 0.4 goes on with scores alone. Disconnecting deletes the row, so the next request is refused. Ninety days unused
   does the same, and the daily sync's job deletes those rows, and codes that are over.
3. **Not Better Auth's OAuth,** though the MCP endpoint uses it. Its access tokens are signed and checked without
   the database, so a computer disconnected in Settings would go on working until its token ran out. Its refresh
   tokens change with every use, and an answer lost on a home connection would sign the computer out. Its device
   sign-in would also be open to every assistant that can register, and hands out a whole session.
4. **The library is named, never assumed.** These services take the account's id from the key and pass it on.
   `asAccount()` stays the MCP route's alone: under it, every write the site has would be open to the key.
5. **A game is found by its Steam app.** An app a sync found owned is that copy's game; then the game whose own
   IGDB record lists it; then the one with a version that does. Claimed as strongly by two games, it is left out
   rather than guessed. All of a game's apps share its score. An app of no game here is named as `missing`, and
   its score stays in Steam until the game is added.
6. **Save State wins.** The plugin sends what a score was here when it last looked, and the write happens only if
   it still is (`setScores`). Changed on both sides, this side's stays and the plugin takes it. Zero is a score;
   null takes one away. The plugin reads the library's version first, so nothing is sent when nothing changed.
7. **Nothing changes before it is seen.** The first sync is worked out and shown in Steam as counts, and waits
   for a yes.
8. **Private games' scores are synced like any other's, and nothing says so.** That answer has scores by app id
   alone; which apps are private is a request of its own, refused to a key without it.
9. **What happens on one side happens on the other** (changed 28 Dec 2026; until then a computer could make a game
   private and never public). The owner: "só precisamos garantir que o que acontece em um lado acontece no outro e
   vice versa. E mantemos isso registrado no banco para sabermos o que trazer de volta depois." So:
   - A game hidden in Steam becomes private here. Each app of a list is heard once (`steam_private_apps`): made
     public again here, it stays public, and stops being hidden there, adult or not.
   - Only a change the plugin saw happen makes a game public: marked private in Steam and then unmarked. A list
     never does, so a computer long off cannot show an old game to everyone. And it only undoes what Steam did:
     `entries.privacy_by` says who made a game private, and one I made private here stays so.
   - An app of no game here waits in that table, and the game comes in private when it is added.
10. **Hidden or shown is one state, the account's** ([all the rules on one page](../../steam-plugin/docs/hiding.md); changed 28 Dec 2026; showing used to be each place's own).
    The owner: "pode ser todos os lugares. Se a gente tiver que gerenciar estado local e a distância por causa do
    oculto vai ficar complicado." `users.hide_private` is that state, for private and adult games alike, and
    `users.hidden_at` when they were last hidden. To show them, a computer says which hiding it saw: if they were
    hidden again since, a "show" that arrives late is ignored. One exception stays local: "Hide when Steam starts"
    hides on that computer alone.
11. **Archived here is Hidden in Steam, for as long as it is archived, and hidden by hand there is archived here.**
    The owner, 26 Dec 2026: "na steam não tem um arquivar. Só tem o ocultar. Aí meio que a gente tem que garantir
    que aquele game nunca saia do ocultar." So taking an archived game out of Hidden does not bring it back: only
    this side does, and then it leaves Hidden. The games already in Hidden when a computer connects are counted, and
    archived only after a yes. An app two games claim counts as archived only when both are. Archiving does not make
    a game private.
12. **What the plugin put in Hidden is written down here** (`steam_hidden_apps`), for each Steam user, with why. Any
    connected computer can then take out what another put in, and none takes a game hidden by the plugin for one
    hidden by hand.
13. **A computer allowed before this is asked again** (`both_ways`). Its yes was to less: it goes on with scores
    alone until allowed anew.

## Consequences

- The plugin keeps its key in a file on the computer, which other programs of the same person can read. What it
  opens is worth little, and Settings > Platforms takes it back. It can show the account's hidden games again and
  make public what Steam made private, which `/connect` says before the yes.
- A new thing to sync is a new route under the same key. If it opens more than the key was allowed, the words on
  `/connect` change with it, and computers already connected are asked again, as they were for private games.
- The key can now tell which games are private or archived, and that is worth more than scores. It is still one file on the
  person's own computer, where the plugin hides those games and Steam itself lists them.
- `steam_private_apps` keeps the Steam numbers of hidden games that are on no shelf, until the account is deleted.
  `/privacy` says so, and that `steam_hidden_apps` keeps the Steam user's number.
- The tables are additions, safe for the code already deployed.
