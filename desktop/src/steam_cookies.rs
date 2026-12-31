//! What signing in through Steam leaves in Save State's window (ADR 015). Linking Steam opens Steam's own
//! page there and comes back; that page keeps its sign-in in cookies, as in any browser. They are taken out
//! of the window, so the sign-in is kept in one place, and a later sign-in starts from Steam's page anew.

use tauri::{AppHandle, Manager};

use crate::steam_family::{OPENS, RENEWS, SignIn};

/// Whether a cookie is one of Steam's sites', by its domain.
fn steams(domain: &str) -> bool {
    let domain = domain.trim_start_matches('.').to_ascii_lowercase();
    ["steampowered.com", "steamcommunity.com", "steam.tv"]
        .iter()
        .any(|steam| domain == *steam || domain.ends_with(&format!(".{steam}")))
}

/// The sign-in among Steam's cookies, each its domain, name and value. The day's is Steam's store's, which
/// the family's service answers to, or another of its sites' when the store has none.
fn sign_in<'a>(cookies: impl Iterator<Item = (&'a str, &'a str, &'a str)>) -> SignIn {
    let mut given = SignIn::default();
    let mut from_store = false;
    for (domain, name, value) in cookies.filter(|(_, _, value)| !value.is_empty()) {
        if name == RENEWS {
            given.renews = Some(value.to_string());
        } else if name == OPENS && !from_store {
            from_store = domain.trim_start_matches('.') == "store.steampowered.com";
            given.opens = Some(value.to_string());
        }
    }
    given
}

/// Takes Steam's cookies out of the window, and answers with the sign-in they held, if any. Never from a
/// synchronous command: reading a window's cookies there waits for itself.
pub fn take(app: &AppHandle) -> SignIn {
    let Some(window) = app.get_webview_window("main") else {
        return SignIn::default();
    };
    let cookies: Vec<_> = window
        .cookies()
        .unwrap_or_default()
        .into_iter()
        .filter(|cookie| cookie.domain().is_some_and(steams))
        .collect();
    let given = sign_in(
        cookies
            .iter()
            .map(|cookie| (cookie.domain().unwrap_or(""), cookie.name(), cookie.value())),
    );
    for cookie in cookies {
        // One for a whole domain is held under ".domain", and `domain()` leaves the first dot out: with two,
        // the web view is asked for the right one. The other is asked for as it is.
        let mut whole = cookie.clone();
        whole.set_domain(format!("..{}", cookie.domain().unwrap_or("")));
        let _ = window.delete_cookie(whole);
        let _ = window.delete_cookie(cookie);
    }
    given
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_steams_own_cookies_are_taken() {
        for steam in [
            "steamcommunity.com",
            ".steampowered.com",
            "login.steampowered.com",
            "Store.SteamPowered.com",
        ] {
            assert!(steams(steam), "{steam}");
        }
        for not in ["savestate.gg", "notsteampowered.com", "steampowered.com.evil.example", ""] {
            assert!(!steams(not), "{not}");
        }
    }

    #[test]
    fn the_stores_own_sign_in_comes_first() {
        let given = |cookies: &[(&str, &str, &str)]| sign_in(cookies.iter().copied());
        let all = given(&[
            ("steamcommunity.com", OPENS, "community"),
            ("store.steampowered.com", OPENS, "store"),
            ("help.steampowered.com", OPENS, "help"),
            ("login.steampowered.com", RENEWS, "long"),
            ("steamcommunity.com", "sessionid", "x"),
        ]);
        assert_eq!(all.opens.as_deref(), Some("store"));
        assert_eq!(all.renews.as_deref(), Some("long"));
        let one = given(&[("steamcommunity.com", OPENS, "community"), ("a", RENEWS, "")]);
        assert_eq!(one.opens.as_deref(), Some("community"));
        assert_eq!(one.renews, None);
    }
}
