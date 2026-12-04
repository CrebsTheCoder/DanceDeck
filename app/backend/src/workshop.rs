use anyhow::{Context, Result, bail, ensure};
use regex::Regex;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::LazyLock};
use url::{Url, form_urlencoded};

static ITEMS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"sharedfiles/filedetails/\?id=([0-9]+)").unwrap());
static EXPLICIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)(?:^|[^\p{L}\p{N}])(?:
            18\s*[+＋]
            |(?:nsfw|n[\s._-]s[\s._-]f[\s._-]w|r[\s._-]?18|18[\s._-]+plus|boobs?|boobies
            |porn(?:o|ography)?|hentai|nudes?|nudity|xxx|adult[\s._-]+only
            |(?:adult|mature|sexual)[\s._-]+content)(?:$|[^\p{L}\p{N}])
        )",
    )
    .unwrap()
});
static TOTALS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
    [
        r#""total_count"\s*:\s*([0-9]+)"#,
        r"(?i)of\s*<b[^>]*>\s*([0-9,]+)",
        r"(?i)of\s+([0-9,]+)\s+(?:entries|results)",
    ]
    .map(|pattern| Regex::new(pattern).unwrap())
});

pub fn is_explicit(item: &Value) -> bool {
    item["title"]
        .as_str()
        .is_some_and(|title| EXPLICIT.is_match(title))
        || item["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|tag| tag.as_str().or_else(|| tag["tag"].as_str()))
            .any(|tag| {
                let tag = tag.trim();
                EXPLICIT.is_match(tag)
                    || ["adult", "mature", "sex", "sexual"]
                        .iter()
                        .any(|label| tag.eq_ignore_ascii_case(label))
            })
}

pub fn parse_page(html: &str) -> Value {
    let html = html.replace(r"\/", "/").replace(r#"\""#, "\"");
    let mut seen = HashSet::new();
    let ids: Vec<_> = ITEMS
        .captures_iter(&html)
        .filter_map(|entry| entry.get(1))
        .map(|match_| match_.as_str())
        .filter(|id| seen.insert(*id))
        .collect();
    let total = TOTALS
        .iter()
        .find_map(|pattern| pattern.captures(&html))
        .and_then(|match_| match_[1].replace(',', "").parse::<u64>().ok());
    json!({ "ids": ids, "total": total })
}

pub fn details(ids: &[Value]) -> Result<Vec<Value>> {
    fetch_details(ids, |_| true)
}

fn fetch_details(ids: &[Value], include: impl Fn(&Value) -> bool) -> Result<Vec<Value>> {
    let mut body = form_urlencoded::Serializer::new(String::new());
    body.append_pair("itemcount", &ids.len().to_string());
    for (index, id) in ids.iter().enumerate() {
        let id = id.as_str().context("Enter the numeric Workshop item ID.")?;
        ensure!(
            (1..=20).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit()),
            "Enter the numeric Workshop item ID."
        );
        body.append_pair(&format!("publishedfileids[{index}]"), id);
    }
    let body = body.finish();
    let response = crate::http::agent(15)
        .post("https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .send(body.as_str());
    let mut response = match response {
        Err(ureq::Error::StatusCode(status)) => {
            bail!("Steam returned {status}. Try again shortly.")
        }
        result => result?,
    };
    let data: Value = response.body_mut().read_json()?;
    let items = data["response"]["publishedfiledetails"]
        .as_array()
        .into_iter()
        .flatten();
    Ok(items
        .filter_map(|item| {
            let app = item["consumer_app_id"]
                .as_u64()
                .or_else(|| item["consumer_app_id"].as_str()?.parse().ok());
            if item["result"] != 1 || app != Some(3474900) || !include(item) {
                return None;
            }
            let id = item["publishedfileid"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| {
                    item["publishedfileid"]
                        .as_u64()
                        .map(|value| value.to_string())
                })?;
            let preview = item["preview_url"]
                .as_str()
                .filter(|url| url.starts_with("https://"))
                .unwrap_or("");
            let bytes = item["file_size"]
                .as_u64()
                .or_else(|| item["file_size"].as_str()?.parse().ok())
                .filter(|&size| size > 0);
            Some(json!({"id":id,"title":item["title"],"preview":preview,
            "subscribers":item["subscriptions"].as_f64(),"bytes":bytes}))
        })
        .collect())
}

pub fn browse(options: &Value) -> Result<Value> {
    let mut url = Url::parse("https://steamcommunity.com/workshop/browse/")?;
    let page = options["page"].as_f64().unwrap_or(1.0).clamp(1.0, 10_000.0);
    url.query_pairs_mut()
        .append_pair("appid", "3474900")
        .append_pair("searchtext", options["query"].as_str().unwrap_or(""))
        .append_pair(
            "browsesort",
            if options["sort"] == "popular" {
                "trend"
            } else {
                "mostrecent"
            },
        )
        .append_pair("section", "readytouse")
        .append_pair("days", "-1")
        .append_pair("p", &page.to_string())
        .append_pair("numperpage", "30")
        .append_pair("l", "english");
    let mut response = crate::http::agent(15)
        .get(url.as_str())
        .call()
        .context("Steam Workshop is unavailable. Try opening it in Steam.")?;
    let html = response.body_mut().read_to_string()?;
    let parsed = parse_page(&html);
    let ids = parsed["ids"].as_array().unwrap();
    let items = if ids.is_empty() {
        let message = html.to_ascii_lowercase();
        ensure!(
            !message.contains("captcha") && !message.contains("access denied"),
            "Steam temporarily blocked the request. Try again shortly."
        );
        Vec::new()
    } else {
        let show_nsfw = options["showNsfw"] == true;
        fetch_details(ids, |item| show_nsfw || !is_explicit(item))?
    };
    let total = parsed["total"].as_u64();
    let has_more =
        page < 10_000.0 && total.map_or(ids.len() >= 30, |total| page * 30.0 < total as f64);
    Ok(json!({"items":items,"page":page,"total":total,"hasMore":has_more}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_explicit_titles_and_steam_tags() {
        for title in [
            "Dance_NSFW.gif",
            "Dancer (18+)",
            "18 + Only",
            "Boobs Dance",
            "[R-18]",
            "N.S.F.W.",
        ] {
            assert!(is_explicit(&json!({"title": title})), "{title}");
        }
        for tags in [
            json!([{"tag":"BoObS"}]),
            json!(["adult"]),
            json!([{"tag":"Mature Content"}]),
        ] {
            assert!(
                is_explicit(&json!({"title":"Dance", "tags":tags})),
                "{tags}"
            );
        }
        for title in [
            "Nudeville",
            "2018+ remixes",
            "Adult Swim",
            "Nsfwless",
            "Dance 18",
        ] {
            assert!(
                !is_explicit(&json!({"title":title, "tags":[{"tag":"Hip Hop"}, null]})),
                "{title}"
            );
        }
    }

    #[test]
    fn parses_escaped_links_deduplicates_and_preserves_order() {
        assert_eq!(
            parse_page(
                r#"sharedfiles\/filedetails\/?id=9007199254740993 sharedfiles/filedetails/?id=1 sharedfiles/filedetails/?id=1 of <b>1,023</b>"#
            ),
            json!({"ids":["9007199254740993","1"],"total":1023}),
        );
        assert_eq!(parse_page("Access Denied"), json!({"ids":[],"total":null}));
        assert_eq!(parse_page(r#"{\"total_count\":12}"#)["total"], 12);
    }
}
