//! Steam's family library (ADR 015), the only code that knows its addresses. Steam gives a family's games
//! to the person's own sign-in alone, so it runs on this computer: Steam's own page takes the password or
//! the QR code as they link Steam, and what that leaves in the window (`steam_cookies.rs`), which can do far
//! more than read a list, is kept in Windows' Credential Manager and never reaches a page, a log or Shelf's
//! server. A page is told whether the account it names is signed in, and is given the games: their apps and
//! names, and not whose each one is.

use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::header::{COOKIE, ORIGIN, REFERER, SET_COOKIE};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::{Url, form_urlencoded};

use crate::commands::now;
use crate::vault::Vault;

const API: &str = "https://api.steampowered.com";
const LOGIN: &str = "https://login.steampowered.com";
const STORE: &str = "https://store.steampowered.com";
/// What Steam's pages keep a sign-in in: the long one, which renews, and the store's own, a day long.
pub const RENEWS: &str = "steamRefresh_steam";
pub const OPENS: &str = "steamLoginSecure";
/// A day's sign-in this close to its end is renewed first.
const ENDS_SOON_MS: u64 = 5 * 60_000;
/// More games than any family shares, and more bytes than their list takes.
const MOST_GAMES: usize = 20_000;
const MOST_BYTES: usize = 16 * 1024 * 1024;
/// Steam's own number for a game, beside its software, videos and tools.
const A_GAME: i64 = 1;

/// Why there is no list, in a word a page has a sentence for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Refusal {
    /// What was named is not a Steam account.
    Invalid,
    /// Nobody is signed in as that account, or Steam ended the sign-in.
    Signedout,
    /// The account is in no Steam family.
    Nofamily,
    /// Steam did not answer, or not in words this knows.
    Steam,
}

/// A game the family shares with the person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Game {
    pub app: String,
    pub name: String,
}

/// What Steam's page gave, as its cookies hold it.
#[derive(Clone, Default)]
pub struct SignIn {
    pub renews: Option<String>,
    pub opens: Option<String>,
}

/// What is kept: whose it is and what renews it. The day's own is asked for again instead, as the two
/// together are more than Windows keeps in one entry.
#[derive(Clone, Serialize, Deserialize)]
struct Kept {
    account: String,
    renews: String,
}

/// The day's sign-in, in memory alone.
#[derive(Clone)]
struct Open {
    account: String,
    token: String,
    ends_at: u64,
}

/// A SteamID64, as Steam writes it.
pub fn steam_account(id: &str) -> bool {
    id.len() == 17 && id.starts_with("7656") && id.bytes().all(|byte| byte.is_ascii_digit())
}

/// Both cookies are `{SteamID64}||{token}`, the bars escaped.
fn parts(cookie: &str) -> Option<(String, String)> {
    let plain = cookie.replace("%7C", "|").replace("%7c", "|");
    let (account, token) = plain.split_once("||")?;
    let clean = token
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'='));
    (steam_account(account) && !token.is_empty() && clean)
        .then(|| (account.to_string(), token.to_string()))
}

/// When a token ends, by its own claims, in milliseconds. One that does not say is taken as ended.
fn ends_at(token: &str) -> u64 {
    #[derive(Deserialize)]
    struct Claims {
        exp: u64,
    }
    token
        .split('.')
        .nth(1)
        .and_then(|claims| URL_SAFE_NO_PAD.decode(claims.trim_end_matches('=')).ok())
        .and_then(|claims| serde_json::from_slice::<Claims>(&claims).ok())
        .map_or(0, |claims| claims.exp.saturating_mul(1000))
}

fn open_of(cookie: &str) -> Option<Open> {
    let (account, token) = parts(cookie)?;
    let ends_at = ends_at(&token);
    Some(Open {
        account,
        token,
        ends_at,
    })
}

/// The value a `Set-Cookie` gives the cookie named `name`.
fn given(headers: &reqwest::header::HeaderMap, name: &str) -> Option<String> {
    headers.get_all(SET_COOKIE).iter().find_map(|header| {
        let first = header.to_str().ok()?.split(';').next()?;
        let (named, value) = first.split_once('=')?;
        (named.trim() == name && parts(value).is_some()).then(|| value.to_string())
    })
}

/// An id Steam writes as a number or as text.
fn id_of(value: Option<&Value>) -> Option<u64> {
    let value = value?;
    value
        .as_u64()
        .or_else(|| value.as_str().and_then(|text| text.parse().ok()))
}

/// The family's id, or that there is none.
fn family_of(answer: &Value) -> Result<u64, Refusal> {
    let said = answer.get("response").ok_or(Refusal::Steam)?;
    if said.get("is_not_member_of_any_group").and_then(Value::as_bool) == Some(true) {
        return Err(Refusal::Nofamily);
    }
    match id_of(said.get("family_groupid")) {
        Some(0) => Err(Refusal::Nofamily),
        Some(id) => Ok(id),
        None => Err(Refusal::Steam),
    }
}

/// The games of the list that are the family's to play: not mine too, not kept from sharing, and games.
fn games_of(answer: &Value, account: &str) -> Result<Vec<Game>, Refusal> {
    let said = answer.get("response").ok_or(Refusal::Steam)?;
    let apps = match said.get("apps") {
        Some(apps) => apps.as_array().ok_or(Refusal::Steam)?,
        // Steam leaves an empty list out, but always says whose list it is.
        None if said.get("owner_steamid").is_some() => return Ok(Vec::new()),
        None => return Err(Refusal::Steam),
    };
    let mine = account.parse::<u64>().ok();
    let mut games = Vec::new();
    for app in apps.iter().take(MOST_GAMES) {
        let owned = app
            .get("owner_steamids")
            .and_then(Value::as_array)
            .is_some_and(|owners| owners.iter().any(|owner| id_of(Some(owner)) == mine));
        let kept_back = id_of(app.get("exclude_reason")).unwrap_or(0) != 0;
        let a_game = app
            .get("app_type")
            .and_then(Value::as_i64)
            .is_none_or(|kind| kind == A_GAME);
        let Some(id) = id_of(app.get("appid")).filter(|id| (1..=u64::from(u32::MAX)).contains(id))
        else {
            continue;
        };
        if owned || kept_back || !a_game {
            continue;
        }
        let name = app.get("name").and_then(Value::as_str).unwrap_or("").trim();
        games.push(Game {
            app: id.to_string(),
            name: name.chars().take(300).collect(),
        });
    }
    Ok(games)
}

/// Where Steam answers, apart so a test can stand in for it.
struct Addresses {
    api: String,
    login: String,
    store: String,
}

pub struct SteamFamily {
    at: Addresses,
    client: Client,
    vault: Box<dyn Vault>,
    kept: Mutex<Option<Kept>>,
    open: Mutex<Option<Open>>,
    /// One reading at a time, so a sign-in is never renewed twice over.
    turn: tokio::sync::Mutex<()>,
}

impl SteamFamily {
    pub fn open(vault: Box<dyn Vault>, version: &str) -> reqwest::Result<Self> {
        let steam = Addresses {
            api: API.into(),
            login: LOGIN.into(),
            store: STORE.into(),
        };
        Self::at(steam, vault, version)
    }

    fn at(at: Addresses, vault: Box<dyn Vault>, version: &str) -> reqwest::Result<Self> {
        let client = Client::builder()
            .user_agent(format!("SaveState/{version}"))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(45))
            // A sign-in is sent where this says and nowhere an answer points to.
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let kept = vault
            .load()
            .and_then(|text| serde_json::from_str::<Kept>(&text).ok())
            .filter(|kept| parts(&kept.renews).is_some_and(|(account, _)| account == kept.account));
        Ok(SteamFamily {
            at,
            client,
            vault,
            kept: Mutex::new(kept),
            open: Mutex::new(None),
            turn: tokio::sync::Mutex::new(()),
        })
    }

    /// Whether this computer holds `account`'s sign-in.
    pub fn signed_in(&self, account: &str) -> bool {
        let kept = self.kept.lock().unwrap().as_ref().map(|kept| kept.account == account);
        let open = || self.open.lock().unwrap().as_ref().map(|open| open.account == account);
        kept.or_else(open).unwrap_or(false)
    }

    /// Takes what Steam's page left, when it is `account`'s: another's is dropped, not kept, and nothing
    /// left changes nothing.
    pub fn take(&self, given: &SignIn, account: &str) {
        let renews = given
            .renews
            .clone()
            .filter(|cookie| parts(cookie).is_some_and(|(whose, _)| whose == account));
        let open = given
            .opens
            .as_deref()
            .and_then(open_of)
            .filter(|open| open.account == account);
        if let Some(renews) = renews {
            let kept = Kept {
                account: account.to_string(),
                renews,
            };
            // Windows refusing it, it is good until the app closes.
            self.keep(&kept);
            *self.kept.lock().unwrap() = Some(kept);
        } else if open.is_none() {
            return;
        } else if !self.signed_in(account) {
            // Good for the day, with nothing to keep; and what was kept was another's.
            self.vault.clear();
            *self.kept.lock().unwrap() = None;
        }
        *self.open.lock().unwrap() = open;
    }

    fn keep(&self, kept: &Kept) -> bool {
        serde_json::to_string(kept).is_ok_and(|text| self.vault.save(&text))
    }

    /// Forgets the sign-in on this computer, for good.
    pub fn sign_out(&self) {
        *self.kept.lock().unwrap() = None;
        *self.open.lock().unwrap() = None;
        self.vault.clear();
    }

    /// The games the family shares with `account`, as Steam lists them now.
    pub async fn read(&self, account: &str) -> Result<Vec<Game>, Refusal> {
        let _turn = self.turn.lock().await;
        if !self.signed_in(account) {
            return Err(Refusal::Signedout);
        }
        let held = self.open.lock().unwrap().clone();
        if let Some(open) = held.filter(|open| open.ends_at > now() + ENDS_SOON_MS) {
            match self.ask(&open).await {
                // Steam may end it before its day is up: renewed once.
                Err(Refusal::Signedout) => {}
                answer => return answer,
            }
        }
        let open = self.renew().await?;
        match self.ask(&open).await {
            Err(Refusal::Signedout) => {
                self.sign_out();
                Err(Refusal::Signedout)
            }
            answer => answer,
        }
    }

    async fn ask(&self, open: &Open) -> Result<Vec<Game>, Refusal> {
        let who = [("steamid", open.account.as_str())];
        let family = family_of(&self.family("GetFamilyGroupForUser", open, &who).await?)?;
        let family = family.to_string();
        let list = [
            ("steamid", open.account.as_str()),
            ("family_groupid", family.as_str()),
            ("include_own", "false"),
            ("include_excluded", "false"),
            ("include_free", "false"),
            ("include_non_games", "false"),
            ("language", "english"),
        ];
        games_of(&self.family("GetSharedLibraryApps", open, &list).await?, &open.account)
    }

    /// One question to Steam's family service. The token goes in the address, the one place it takes it, so
    /// no error of the client's, which name the address, is ever written down.
    async fn family(&self, method: &str, open: &Open, query: &[(&str, &str)]) -> Result<Value, Refusal> {
        let mut url = Url::parse(&format!("{}/IFamilyGroupsService/{method}/v1/", self.at.api))
            .map_err(|_| Refusal::Steam)?;
        url.query_pairs_mut()
            .append_pair("access_token", &open.token)
            .extend_pairs(query);
        let answer = self.client.get(url).send().await.map_err(|_| Refusal::Steam)?;
        match answer.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(Refusal::Signedout),
            status if !status.is_success() => return Err(Refusal::Steam),
            _ => {}
        }
        json_of(answer).await
    }

    /// The day's sign-in, asked for again with the long one, as the store's own pages do it: Steam's sign-in
    /// server gives a word to hand the store, and the store answers with the cookie.
    async fn renew(&self) -> Result<Open, Refusal> {
        let Some(kept) = self.kept.lock().unwrap().clone() else {
            // Good for its day alone, and the day is over.
            self.sign_out();
            return Err(Refusal::Signedout);
        };
        let first = self
            .send(
                &format!("{}/jwt/ajaxrefresh", self.at.login),
                &[("redir".into(), format!("{}/", self.at.store))],
                Some(format!("{RENEWS}={}", kept.renews)),
            )
            .await?;
        // Steam gives a new long one now and then: kept, or the old one ends with it.
        if let Some(renews) = given(first.headers(), RENEWS)
            && parts(&renews).is_some_and(|(account, _)| account == kept.account)
        {
            let newer = Kept {
                account: kept.account.clone(),
                renews,
            };
            self.keep(&newer);
            *self.kept.lock().unwrap() = Some(newer);
        }
        let said = json_of(first).await?;
        if said.get("success").and_then(Value::as_bool) != Some(true) {
            self.sign_out();
            return Err(Refusal::Signedout);
        }
        let to = said
            .get("login_url")
            .and_then(Value::as_str)
            .and_then(|to| Url::parse(to).ok())
            .ok_or(Refusal::Steam)?;
        // Only ever handed to the store.
        if Url::parse(&self.at.store).map(|store| store.origin()) != Ok(to.origin()) {
            return Err(Refusal::Steam);
        }
        let fields: Vec<(String, String)> = said
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(key, value)| match value {
                Value::String(text) => Some((key.clone(), text.clone())),
                Value::Bool(_) | Value::Number(_) => Some((key.clone(), value.to_string())),
                _ => None,
            })
            .collect();
        let second = self.send(to.as_str(), &fields, None).await?;
        let open = given(second.headers(), OPENS)
            .and_then(|cookie| open_of(&cookie))
            .filter(|open| open.account == kept.account)
            .ok_or(Refusal::Steam)?;
        *self.open.lock().unwrap() = Some(open.clone());
        Ok(open)
    }

    async fn send(
        &self,
        to: &str,
        fields: &[(String, String)],
        cookie: Option<String>,
    ) -> Result<reqwest::Response, Refusal> {
        let body = form_urlencoded::Serializer::new(String::new())
            .extend_pairs(fields)
            .finish();
        let mut asking = self
            .client
            .post(to)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header(ORIGIN, &self.at.store)
            .header(REFERER, format!("{}/", self.at.store))
            .body(body);
        if let Some(cookie) = cookie {
            asking = asking.header(COOKIE, cookie);
        }
        let answer = asking.send().await.map_err(|_| Refusal::Steam)?;
        if answer.status().is_success() {
            Ok(answer)
        } else {
            Err(Refusal::Steam)
        }
    }
}

async fn json_of(mut answer: reqwest::Response) -> Result<Value, Refusal> {
    let mut body = Vec::new();
    while let Some(piece) = answer.chunk().await.map_err(|_| Refusal::Steam)? {
        if body.len() + piece.len() > MOST_BYTES {
            return Err(Refusal::Steam);
        }
        body.extend_from_slice(&piece);
    }
    serde_json::from_slice(&body).map_err(|_| Refusal::Steam)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::real_debrid::double::{Asked, answer, memory, serve};

    const ME: &str = "76561190000000001";
    const SOMEONE: &str = "76561190000000002";

    fn block<T>(work: impl Future<Output = T>) -> T {
        tauri::async_runtime::block_on(work)
    }

    /// A made-up token that ends at `exp`, in seconds.
    fn token(exp: u64) -> String {
        let claims = URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{exp}}}"#));
        format!("made.{claims}.up")
    }

    fn cookie(account: &str, exp: u64) -> String {
        format!("{account}%7C%7C{}", token(exp))
    }

    fn far_off() -> u64 {
        now() / 1000 + 86_400
    }

    fn with(address: &str, vault: Arc<crate::vault::Memory>) -> SteamFamily {
        let at = Addresses {
            api: address.into(),
            login: address.into(),
            store: address.into(),
        };
        SteamFamily::at(at, Box::new(vault), "0.0.0").unwrap()
    }

    fn kept() -> String {
        serde_json::to_string(&Kept {
            account: ME.into(),
            renews: cookie(ME, far_off()),
        })
        .unwrap()
    }

    fn signed_in(account: &str) -> SignIn {
        SignIn {
            renews: Some(cookie(account, far_off())),
            opens: Some(cookie(account, far_off())),
        }
    }

    const FAMILY: &str = r#"{"response":{"family_groupid":"123","is_not_member_of_any_group":false}}"#;
    const LIST: &str = r#"{"response":{"owner_steamid":"76561190000000001","apps":[
        {"appid":620,"owner_steamids":["76561190000000002"],"name":"Portal 2","exclude_reason":0,"app_type":1},
        {"appid":400,"owner_steamids":["76561190000000001","76561190000000002"],"name":"Mine too","app_type":1},
        {"appid":500,"owner_steamids":["76561190000000002"],"name":"Not shared","exclude_reason":3,"app_type":1},
        {"appid":600,"owner_steamids":["76561190000000002"],"name":"A tool","app_type":4},
        {"appid":700,"owner_steamids":["76561190000000002"],"name":"Says no kind"}]}}"#;

    fn list(asked: &Asked) -> Option<Vec<u8>> {
        if asked.line.contains("GetFamilyGroupForUser") {
            Some(answer("200 OK", FAMILY))
        } else if asked.line.contains("GetSharedLibraryApps") {
            Some(answer("200 OK", LIST))
        } else {
            None
        }
    }

    fn with_cookie(cookie: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 200 OK\r\nSet-Cookie: {cookie}; Path=/; Secure; HttpOnly\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[test]
    fn a_steam_account_is_its_64_bit_id() {
        assert!(steam_account(ME));
        for not in ["", "765", "7656119000000000x", "12345678901234567", "765611900000000011"] {
            assert!(!steam_account(not), "{not}");
        }
    }

    #[test]
    fn a_cookie_is_an_account_and_a_token() {
        assert_eq!(
            parts(&format!("{ME}%7C%7Cabc.def-_.g")),
            Some((ME.into(), "abc.def-_.g".into()))
        );
        assert_eq!(parts(&format!("{ME}||abc")), Some((ME.into(), "abc".into())));
        for not in ["", "deleted", "1||abc", &format!("{ME}||"), &format!("{ME}||a\r\nb")] {
            assert_eq!(parts(not), None, "{not}");
        }
    }

    #[test]
    fn a_token_says_when_it_ends() {
        assert_eq!(ends_at(&token(1_800_000_000)), 1_800_000_000_000);
        assert_eq!(ends_at("nothing"), 0);
    }

    #[test]
    fn only_shared_games_that_are_not_mine_are_listed() {
        let games = games_of(&serde_json::from_str(LIST).unwrap(), ME).unwrap();
        let names: Vec<&str> = games.iter().map(|game| game.name.as_str()).collect();
        assert_eq!(names, ["Portal 2", "Says no kind"]);
        assert_eq!(games[0].app, "620");
    }

    #[test]
    fn an_empty_family_is_told_from_an_answer_not_understood() {
        let said = |text: &str| games_of(&serde_json::from_str(text).unwrap(), ME);
        assert_eq!(said(r#"{"response":{"owner_steamid":"1"}}"#), Ok(vec![]));
        assert_eq!(said(r#"{"response":{}}"#), Err(Refusal::Steam));
        assert_eq!(said(r#"{}"#), Err(Refusal::Steam));
    }

    #[test]
    fn no_family_is_said_so() {
        let said = |text: &str| family_of(&serde_json::from_str(text).unwrap());
        assert_eq!(
            said(r#"{"response":{"is_not_member_of_any_group":true}}"#),
            Err(Refusal::Nofamily)
        );
        assert_eq!(said(FAMILY), Ok(123));
        assert_eq!(said(r#"{"response":{}}"#), Err(Refusal::Steam));
    }

    #[test]
    fn a_sign_in_is_kept_and_read_again() {
        let vault = memory(None);
        let steam = with("http://127.0.0.1:9", vault.clone());
        assert!(!steam.signed_in(ME));
        steam.take(&signed_in(ME), ME);
        assert!(steam.signed_in(ME));
        let again = with("http://127.0.0.1:9", vault.clone());
        assert!(again.signed_in(ME));
        assert!(!again.signed_in(SOMEONE));
        again.sign_out();
        assert!(!again.signed_in(ME));
        assert_eq!(*vault.0.lock().unwrap(), None);
    }

    #[test]
    fn another_accounts_sign_in_is_not_kept() {
        let vault = memory(None);
        let steam = with("http://127.0.0.1:9", vault.clone());
        steam.take(&signed_in(SOMEONE), ME);
        assert!(!steam.signed_in(ME));
        assert!(!steam.signed_in(SOMEONE));
        assert_eq!(*vault.0.lock().unwrap(), None);
    }

    #[test]
    fn nothing_left_in_the_window_changes_nothing() {
        let before = kept();
        let vault = memory(Some(&before));
        let steam = with("http://127.0.0.1:9", vault.clone());
        steam.take(&SignIn::default(), ME);
        assert!(steam.signed_in(ME));
        // Nor does a day's sign-in alone put the long one out.
        let day = SignIn {
            renews: None,
            opens: Some(cookie(ME, far_off())),
        };
        steam.take(&day, ME);
        assert_eq!(*vault.0.lock().unwrap(), Some(before));
    }

    #[test]
    fn a_days_sign_in_alone_is_good_for_the_day_and_kept_nowhere() {
        let vault = memory(None);
        let steam = with(&serve(|asked| list(asked).unwrap()), vault.clone());
        let day = SignIn {
            renews: None,
            opens: Some(cookie(ME, far_off())),
        };
        steam.take(&day, ME);
        assert_eq!(block(steam.read(ME)).unwrap().len(), 2);
        assert_eq!(*vault.0.lock().unwrap(), None);
    }

    #[test]
    fn what_is_kept_fits_windows_and_leaves_the_days_token_out() {
        let vault = memory(None);
        let steam = with("http://127.0.0.1:9", vault.clone());
        let mut given = signed_in(ME);
        given.opens = Some(format!("{ME}%7C%7C{}.open", token(far_off())));
        steam.take(&given, ME);
        let text = vault.0.lock().unwrap().clone().unwrap();
        assert!(!text.contains(".open"));
        // An entry holds 2,560 bytes, two to a letter.
        assert!(text.len() + 700 < 1_280);
    }

    #[test]
    fn the_list_is_read_with_the_days_sign_in() {
        let steam = with(&serve(|asked| list(asked).unwrap()), memory(None));
        steam.take(&signed_in(ME), ME);
        assert_eq!(block(steam.read(ME)).unwrap().len(), 2);
        assert_eq!(block(steam.read(SOMEONE)), Err(Refusal::Signedout));
    }

    #[test]
    fn nobody_signed_in_asks_steam_nothing() {
        let steam = with(&serve(|_| panic!("asked")), memory(None));
        assert_eq!(block(steam.read(ME)), Err(Refusal::Signedout));
    }

    /// Steam's sign-in and store, renewing: the long sign-in's request, then the store's.
    fn renewing(asked: &Asked, address: &str) -> Vec<u8> {
        if let Some(listed) = list(asked) {
            return listed;
        }
        if asked.line.starts_with("POST /jwt/ajaxrefresh") {
            let newer = format!("{RENEWS}={}", cookie(ME, far_off() + 1));
            let body = format!(
                r#"{{"success":true,"login_url":"{address}/login/settoken","steamID":"{ME}","nonce":"a","auth":"b"}}"#
            );
            return with_cookie(&newer, &body);
        }
        assert!(asked.line.starts_with("POST /login/settoken"), "{}", asked.line);
        with_cookie(&format!("{OPENS}={}", cookie(ME, far_off())), r#"{"result":1}"#)
    }

    /// `serve`, for a handler that needs to know its own address.
    fn serve_at(handler: impl Fn(&Asked, &str) -> Vec<u8> + Send + 'static) -> String {
        let own = Arc::new(Mutex::new(String::new()));
        let told = own.clone();
        let address = serve(move |asked| handler(asked, &told.lock().unwrap()));
        *own.lock().unwrap() = address.clone();
        address
    }

    #[test]
    fn a_kept_sign_in_is_renewed_and_the_newer_one_kept() {
        let before = kept();
        let vault = memory(Some(&before));
        let steam = with(&serve_at(renewing), vault.clone());
        assert_eq!(block(steam.read(ME)).unwrap().len(), 2);
        let after = vault.0.lock().unwrap().clone().unwrap();
        assert_ne!(after, before);
    }

    #[test]
    fn a_sign_in_steam_ended_is_forgotten() {
        let vault = memory(Some(&kept()));
        let steam = with(
            &serve(|_| answer("200 OK", r#"{"success":false,"error":21}"#)),
            vault.clone(),
        );
        assert_eq!(block(steam.read(ME)), Err(Refusal::Signedout));
        assert!(!steam.signed_in(ME));
        assert_eq!(*vault.0.lock().unwrap(), None);
    }

    #[test]
    fn steam_not_answering_keeps_the_sign_in() {
        let vault = memory(Some(&kept()));
        let steam = with(&serve(|_| answer("503 Service Unavailable", "")), vault.clone());
        assert_eq!(block(steam.read(ME)), Err(Refusal::Steam));
        assert!(steam.signed_in(ME));
        assert!(vault.0.lock().unwrap().is_some());
    }

    #[test]
    fn a_renewal_is_handed_to_the_store_alone() {
        let steam = with(
            &serve(|asked| {
                assert!(asked.line.starts_with("POST /jwt/ajaxrefresh"));
                answer(
                    "200 OK",
                    r#"{"success":true,"login_url":"https://store.steampowered.com.evil.example/x","nonce":"a"}"#,
                )
            }),
            memory(Some(&kept())),
        );
        assert_eq!(block(steam.read(ME)), Err(Refusal::Steam));
    }

    #[test]
    fn a_days_sign_in_steam_refuses_is_renewed_once() {
        let refused = Arc::new(AtomicUsize::new(0));
        let count = refused.clone();
        let steam = with(
            &serve_at(move |asked, address| {
                if asked.line.contains("GetFamilyGroupForUser")
                    && count.fetch_add(1, Ordering::SeqCst) == 0
                {
                    return answer("401 Unauthorized", "");
                }
                renewing(asked, address)
            }),
            memory(None),
        );
        steam.take(&signed_in(ME), ME);
        assert_eq!(block(steam.read(ME)).unwrap().len(), 2);
        assert_eq!(refused.load(Ordering::SeqCst), 2);
    }
}
