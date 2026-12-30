//! Steam's own sign-in page, in a window of its own (ADR 015). The person signs in as they would in a
//! browser: the password or the QR code is between them and Steam, and nothing here reads what is typed.
//! Once Steam says they are in, the window closes and its cookies are read. It is a private window: it
//! shares nothing with Shelf's, and leaves nothing behind when it closes.

use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::steam_family::{OPENS, RENEWS, Refusal, SignIn};

pub const LABEL: &str = "steam-sign-in";

const SIGN_IN: &str = "https://store.steampowered.com/login/?redir=about%2F";
/// Whose cookies the two are.
const STORE: &str = "https://store.steampowered.com/";
const LOGIN: &str = "https://login.steampowered.com/";

/// How long the window waits for the person before it gives up.
const MOST_WAITING: Duration = Duration::from_secs(10 * 60);
const LOOK_EVERY: Duration = Duration::from_millis(500);
/// How long the long sign-in may come after the store's. Without it, today's is all there is.
const BOTH_WITHIN: Duration = Duration::from_secs(4);

/// Steam's own pages, which signing in goes through, and nothing else.
fn steams(url: &Url) -> bool {
    if url.scheme() == "about" {
        return true;
    }
    let ours = |host: &str| {
        ["steampowered.com", "steamcommunity.com"]
            .iter()
            .any(|steam| host == *steam || host.ends_with(&format!(".{steam}")))
    };
    url.scheme() == "https" && url.port().is_none() && url.host_str().is_some_and(ours)
}

fn cookie(window: &WebviewWindow, address: &str, name: &str) -> Option<String> {
    let address = Url::parse(address).ok()?;
    window
        .cookies_for_url(address)
        .ok()?
        .into_iter()
        .find(|cookie| cookie.name() == name && !cookie.value().is_empty())
        .map(|cookie| cookie.value().to_string())
}

/// Opens Steam's sign-in and waits for what it gives. The one already open is brought forward instead.
pub async fn sign_in(app: &AppHandle, title: &str) -> Result<SignIn, Refusal> {
    if let Some(open) = app.get_webview_window(LABEL) {
        let _ = open.set_focus();
        return Err(Refusal::Busy);
    }
    let window = open(app, title).map_err(|error| {
        eprintln!("could not open Steam's sign-in: {error}");
        Refusal::Failed
    })?;
    let _ = window.set_focus();
    let given = wait(app, &window).await;
    let _ = window.close();
    given
}

async fn wait(app: &AppHandle, window: &WebviewWindow) -> Result<SignIn, Refusal> {
    let started = Instant::now();
    let mut first_in: Option<Instant> = None;
    while started.elapsed() < MOST_WAITING {
        tokio::time::sleep(LOOK_EVERY).await;
        if app.get_webview_window(LABEL).is_none() {
            return Err(Refusal::Closed);
        }
        let Some(opens) = cookie(window, STORE, OPENS) else {
            continue;
        };
        let since = *first_in.get_or_insert_with(Instant::now);
        let renews = cookie(window, LOGIN, RENEWS);
        if renews.is_some() || since.elapsed() > BOTH_WITHIN {
            return Ok(SignIn {
                renews,
                opens: Some(opens),
            });
        }
    }
    Err(Refusal::Closed)
}

fn open(app: &AppHandle, title: &str) -> tauri::Result<WebviewWindow> {
    let page = Url::parse(SIGN_IN).expect("Steam's address is an address");
    let mut window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(page))
        .title(title)
        .inner_size(900.0, 720.0)
        .center()
        .incognito(true)
        .on_navigation(steams)
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some(dir) = crate::data_dir() {
        window = window.data_directory(dir);
    }
    window.build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_keeps_to_steam() {
        let stays = |address: &str| steams(&Url::parse(address).unwrap());
        assert!(stays(SIGN_IN));
        assert!(stays("https://login.steampowered.com/jwt/finalizelogin"));
        assert!(stays("https://steamcommunity.com/login/settoken"));
        assert!(stays("about:blank"));
        for not in [
            "http://store.steampowered.com/login/",
            "https://store.steampowered.com.evil.example/login/",
            "https://notsteampowered.com/",
            "https://store.steampowered.com:8443/",
            "https://savestate.gg/",
            "steam://install/10",
            "file:///C:/x.exe",
        ] {
            assert!(!stays(not), "{not}");
        }
    }
}
