# ADR 014: The Steam plugin leaves Save State

- **Status:** accepted, 29 Dec 2026
- **Date:** 29 Dec 2026
- **Decides:** that the Steam plugin is a project of its own again, with no connection to Save State. It replaces
  [ADR 012](012-steam-plugin-here.md) and [ADR 013](013-steam-plugin-account.md).

## Context

Save State for Steam moved in on 26 Dec 2026 to sync scores, statuses and private games with an account. Three days
later the owner found that the sync needed too many rules, and that Steam already keeps all the plugin needs: its
private marks and its Hidden collection follow the Steam account to every computer.

The owner, on 29 Dec 2026: "Create a separate GitHub project for this [...] because it's not save state anymore. And
remove any save state connections [...] This is the only thing that this plugin is going to do. It's going to focus
on privacy, and that's it."

## Decisions

1. **The plugin is [Low Profile](https://github.com/ldallacqua/low-profile),** in a repository of its own. It hides
   adult and private games in Steam, and knows nothing of Save State. `steam-plugin/` and its CI job are gone from
   here; its history before this stays in this repository's.
2. **The connection is gone from the site:** `/connect`, `/api/v1/steam/…`, `/api/v1/me/steam/…`, and the computers
   in Settings > Platforms. A key handed out before opens nothing.
3. **What Save State does by itself stays:** private and adult games, the account's one hide switch, Hide now,
   scores and statuses, and linking a Steam account to bring in its games ([ADR 003](003-platform-sync.md)).
4. **A game keeps what the sync gave it.** One that Steam made private stays private, and one it archived stays
   archived, until its account says otherwise: nothing a person hid is shown by this change.
5. **The tables wait.** `steam_connections`, `steam_connect_requests`, `steam_private_apps` and `steam_hidden_apps`
   are used by nothing and no longer written. What they hold goes with its account, and the daily job still forgets
   computers 90 days after their last use, codes that are over and the addresses that asked for them, as `/privacy`
   had promised (`steam-leftovers.ts`). A later release drops them, once no deployed
   code names them and the owner has said yes to deleting what they hold. `/privacy` says so until then.
   `entries.privacy_by` and `users.hidden_at` stay: the site uses both itself.

## Consequences

- A game hidden in Steam that is not on the shelf comes in like any other when it is added: it is made private here
  by hand.
- A computer with version 0.4 of the old plugin can no longer reach Save State. Low Profile replaces it there.
