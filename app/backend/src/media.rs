use crate::{downloader, http, library, process};
use anyhow::{Context, Result, bail, ensure};
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use url::Url;

const CANCELED: &str = "Canceled.";
const RELEASE_API: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const RELEASE_FILES: &str = "https://github.com/yt-dlp/yt-dlp/releases/download/";

static JOBS: LazyLock<Mutex<HashMap<(PathBuf, &'static str), Arc<AtomicBool>>>> =
    LazyLock::new(Mutex::default);
static STOPPING: AtomicBool = AtomicBool::new(false);
static YOUTUBE_PATH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^/(?:shorts|live|embed)/([A-Za-z0-9_-]{11})/?$").unwrap());
static YOUTUBE_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{11}$").unwrap());
static INSTAGRAM_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^/(?:[A-Za-z0-9_.]+/)?(p|reel|reels|tv)/([A-Za-z0-9_-]+)/?$").unwrap()
});

struct Asset<'a> {
    url: &'a str,
    sha256: &'a str,
    size: u64,
}

struct Model {
    id: &'static str,
    name: &'static str,
    file: &'static str,
    asset: Asset<'static>,
}

const MODELS: [Model; 3] = [
    Model {
        id: "general",
        name: "BiRefNet Lite",
        file: "birefnet-lite-512.onnx",
        asset: Asset {
            url: "https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c/onnx/model.onnx?download=true",
            sha256: "1cb0fb360dadd15af77c639085d77a9df67db0c64315560c3de005f676345ac2",
            size: 191877254,
        },
    },
    Model {
        id: "ben2",
        name: "BEN2",
        file: "ben2-base.onnx",
        asset: Asset {
            url: "https://huggingface.co/PramaLLC/BEN2/resolve/e48a20765fb421d19dcdb0bf3cc61e802ca5ec8f/BEN2_Base.onnx?download=true",
            sha256: "22cea62108ff53b7ccc20f7a008bf30494228d84b1687f29ecbe76936a998101",
            size: 222932053,
        },
    },
    Model {
        id: "anime",
        name: "IS-Net Anime",
        file: "isnet-anime-1024.onnx",
        asset: Asset {
            url: "https://huggingface.co/skytnt/anime-seg/resolve/976cbb9ba61600e0993d1ee2a8a247ae05d183ee/isnetis.onnx?download=true",
            sha256: "f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99",
            size: 176069933,
        },
    },
];

struct Job {
    key: (PathBuf, &'static str),
    canceled: Arc<AtomicBool>,
}

impl Job {
    fn start(root: &Path, tool: &'static str) -> Result<Self> {
        let key = (root.to_owned(), tool);
        let mut jobs = JOBS.lock().unwrap();
        ensure!(!STOPPING.load(Ordering::Relaxed), "Dance Deck is closing.");
        ensure!(!jobs.contains_key(&key), "This tool is already running.");
        let canceled = Arc::new(AtomicBool::new(false));
        jobs.insert(key.clone(), canceled.clone());
        Ok(Self { key, canceled })
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        JOBS.lock().unwrap().remove(&self.key);
    }
}

pub fn cancel(root: &Path, tool: &str) {
    let jobs = JOBS.lock().unwrap();
    for ((directory, name), canceled) in jobs.iter() {
        if directory == root && *name == tool {
            canceled.store(true, Ordering::Relaxed);
        }
    }
}

pub fn stop() {
    STOPPING.store(true, Ordering::Relaxed);
    for canceled in JOBS.lock().unwrap().values() {
        canceled.store(true, Ordering::Relaxed);
    }
}

fn model(id: &str) -> Result<&'static Model> {
    MODELS
        .iter()
        .find(|model| model.id == id)
        .context("Choose a background removal model.")
}

fn file_size(path: &Path) -> Result<Option<u64>> {
    match fs::metadata(path) {
        Ok(stat) => Ok(stat.is_file().then_some(stat.len())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn status(root: &Path) -> Result<Value> {
    let mut models = serde_json::Map::new();
    for model in MODELS {
        models.insert(
            model.id.into(),
            json!(file_size(&root.join(model.file))? == Some(model.asset.size)),
        );
    }
    Ok(
        json!({"modelReady":models,"downloaderReady":file_size(&root.join("yt-dlp.exe"))?.is_some_and(|size| size > 0)}),
    )
}

fn video_url(input: &str) -> Option<String> {
    if input.len() >= 2048 {
        return None;
    }
    let url = Url::parse(input.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    match url.host_str()? {
        "youtu.be" | "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" => {
            let path = url.path();
            let id = if url.host_str() == Some("youtu.be") {
                path.strip_prefix('/')?
                    .strip_suffix('/')
                    .unwrap_or(&path[1..])
                    .to_owned()
            } else if matches!(path, "/watch" | "/watch/") {
                url.query_pairs()
                    .find(|(key, _)| key == "v")?
                    .1
                    .into_owned()
            } else {
                YOUTUBE_PATH.captures(path)?.get(1)?.as_str().to_owned()
            };
            YOUTUBE_ID
                .is_match(&id)
                .then(|| format!("https://www.youtube.com/watch?v={id}"))
        }
        "instagram.com" | "www.instagram.com" | "m.instagram.com" => {
            let path = INSTAGRAM_PATH.captures(url.path())?;
            let kind = if &path[1] == "reels" {
                "reel"
            } else {
                &path[1]
            };
            Some(format!("https://www.instagram.com/{kind}/{}/", &path[2]))
        }
        _ => None,
    }
}

fn download_asset(
    asset: &Asset<'_>,
    target: &Path,
    message: &str,
    report: &(impl Fn(Value) + Sync),
    canceled: &AtomicBool,
) -> Result<()> {
    process::checked(canceled, CANCELED)?;
    let mut response = http::agent(900).get(asset.url).call()?;
    let mut reader = response.body_mut().as_reader();
    let mut temporary =
        tempfile::NamedTempFile::new_in(target.parent().context("Invalid download directory.")?)?;
    let mut hash = Sha256::new();
    let mut bytes = 0u64;
    let mut chunk = [0u8; 64 * 1024];
    let mut last = None;
    loop {
        process::checked(canceled, CANCELED)?;
        let length = reader.read(&mut chunk)?;
        if length == 0 {
            break;
        }
        bytes += length as u64;
        ensure!(
            bytes <= asset.size,
            "The setup download exceeded its expected size."
        );
        hash.update(&chunk[..length]);
        temporary.write_all(&chunk[..length])?;
        if last.is_none_or(|at: Instant| at.elapsed() >= Duration::from_millis(250)) {
            last = Some(Instant::now());
            report(json!({"message":message,"fraction":bytes as f64 / asset.size as f64}));
        }
    }
    ensure!(
        bytes == asset.size && format!("{:x}", hash.finalize()) == asset.sha256,
        "The setup download failed verification. Please try again."
    );
    process::checked(canceled, CANCELED)?;
    temporary.persist(target)?;
    Ok(())
}

pub fn setup_model(root: &Path, id: &str, report: &(impl Fn(Value) + Sync)) -> Result<()> {
    let job = Job::start(root, "background")?;
    let model = model(id)?;
    let target = root.join(model.file);
    if file_size(&target)? != Some(model.asset.size) {
        fs::create_dir_all(root)?;
        let message = format!("Downloading {}…", model.name);
        report(json!({"message":message}));
        download_asset(&model.asset, &target, &message, report, &job.canceled)?;
    }
    Ok(())
}

fn setup_downloader(
    root: &Path,
    update: bool,
    report: &(impl Fn(Value) + Sync),
    canceled: &AtomicBool,
) -> Result<PathBuf> {
    let target = root.join("yt-dlp.exe");
    let cached = file_size(&target)?;
    if !update && cached.is_some_and(|size| size > 0) {
        return Ok(target);
    }
    fs::create_dir_all(root)?;
    report(json!({"message":"Checking for the latest yt-dlp…"}));
    let data: Value = http::agent(20)
        .get(RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .call()?
        .body_mut()
        .read_json()?;
    let entry = data["assets"]
        .as_array()
        .and_then(|entries| entries.iter().find(|entry| entry["name"] == "yt-dlp.exe"))
        .context("Could not verify the latest yt-dlp release.")?;
    let asset = Asset {
        url: entry["browser_download_url"].as_str().unwrap_or(""),
        sha256: entry["digest"]
            .as_str()
            .unwrap_or("")
            .strip_prefix("sha256:")
            .unwrap_or(""),
        size: entry["size"].as_u64().unwrap_or(0),
    };
    let tag = asset
        .url
        .strip_prefix(RELEASE_FILES)
        .and_then(|rest| rest.strip_suffix("/yt-dlp.exe"));
    ensure!(
        tag.is_some_and(|tag| !tag.is_empty()
            && tag
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
            && asset.size > 0
            && asset.sha256.len() == 64
            && asset.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "Could not verify the latest yt-dlp release."
    );
    if cached != Some(asset.size) || library::hash(&target)? != asset.sha256 {
        download_asset(&asset, &target, "Downloading yt-dlp…", report, canceled)?;
    }
    Ok(target)
}

pub fn update(root: &Path, report: &(impl Fn(Value) + Sync)) -> Result<()> {
    let job = Job::start(root, "download")?;
    setup_downloader(root, true, report, &job.canceled)?;
    Ok(())
}

fn setup_runtime(
    root: &Path,
    report: &(impl Fn(Value) + Sync),
    canceled: &AtomicBool,
) -> Result<PathBuf> {
    let release = downloader::release();
    let target = root.join(release["executable"].as_str().unwrap());
    if file_size(&target)? == release["executableSize"].as_u64() {
        return Ok(target);
    }
    let temporary = tempfile::Builder::new().prefix("job-").tempdir_in(root)?;
    let archive = temporary.path().join("deno.zip");
    let extracted = temporary.path().join("deno.exe");
    let asset = Asset {
        url: release["url"].as_str().unwrap(),
        sha256: release["sha256"].as_str().unwrap(),
        size: release["size"].as_u64().unwrap(),
    };
    let message = "Downloading the video downloader runtime…";
    report(json!({"message":message}));
    download_asset(&asset, &archive, message, report, canceled)?;
    downloader::extract(&archive, &extracted)?;
    process::checked(canceled, CANCELED)?;
    fs::rename(extracted, &target)?;
    Ok(target)
}

fn save(source: &Path, downloads: &Path, name: &Path) -> Result<String> {
    let ext = name
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let stem = name
        .file_stem()
        .and_then(|value| value.to_str())
        .context("Invalid output filename.")?;
    // Write an unpublished file first so an I/O error never exposes a partial download.
    let mut temporary = tempfile::NamedTempFile::new_in(downloads)?;
    io::copy(&mut File::open(source)?, &mut temporary)?;
    temporary.as_file().sync_all()?;
    let source = temporary.into_temp_path();
    for suffix in 1.. {
        let filename = if suffix == 1 {
            name.to_string_lossy().into_owned()
        } else {
            format!("{stem} ({suffix}).{ext}")
        };
        match fs::hard_link(&source, downloads.join(&filename)) {
            Ok(()) => return Ok(filename),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => {
                let destination = downloads.join(&filename);
                let mut output = match File::create_new(&destination) {
                    Ok(file) => file,
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(_) => return Err(error.into()),
                };
                if let Err(error) =
                    File::open(&source).and_then(|mut source| io::copy(&mut source, &mut output))
                {
                    drop(output);
                    let _ = fs::remove_file(destination);
                    return Err(error.into());
                }
                return Ok(filename);
            }
        }
    }
    unreachable!()
}

pub fn download(
    root: &Path,
    input: &str,
    downloads: &Path,
    report: &(impl Fn(Value) + Sync),
) -> Result<Vec<String>> {
    let url = video_url(input)
        .context("Paste a link to a YouTube video, Short, or public Instagram video or reel.")?;
    let job = Job::start(root, "download")?;
    let downloader = setup_downloader(root, false, report, &job.canceled)?;
    let deno = setup_runtime(root, report, &job.canceled)?;
    let workspace = tempfile::Builder::new().prefix("job-").tempdir_in(root)?;
    let directory = workspace.path();
    let executable = std::env::current_exe()?;
    let media_bin = executable
        .parent()
        .context("The application directory is unavailable.")?
        .join("media-bin");
    report(json!({"message":"Reading video link…"}));
    let mut files = Vec::new();
    let output = process::run(
        process::command(downloader)
            .current_dir(directory)
            .args([
                "--ignore-config",
                "--no-plugin-dirs",
                "--no-playlist",
                "--no-overwrites",
                "--no-simulate",
                "--encoding",
                "utf-8",
                "--windows-filenames",
                "--no-colors",
                "--newline",
                "--progress",
                "--progress-delta",
                "0.4",
                "--socket-timeout",
                "20",
                "--no-js-runtimes",
                "--js-runtimes",
            ])
            .arg(format!("deno:{}", deno.display()))
            .arg("--ffmpeg-location")
            .arg(media_bin)
            .args([
                "-f",
                "bv[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1]/bv*+ba/b",
                "--merge-output-format",
                "mp4",
                "--recode-video",
                "mp4",
                "--print",
                "after_move:DD_FILE:%(filepath)j",
                "--progress-template",
                "download:DD_PROGRESS:%(progress._percent_str)s",
                "--output",
                "%(title).100B [%(id).32B].%(ext)s",
                "--",
                &url,
            ]),
        Duration::from_secs(24 * 60 * 60),
        &job.canceled,
        CANCELED,
        true,
        |line| {
            if let Some(file) = line
                .strip_prefix("DD_FILE:")
                .and_then(|file| serde_json::from_str::<PathBuf>(file).ok())
            {
                files.push(file);
            } else if let Some(percent) = line
                .strip_prefix("DD_PROGRESS:")
                .and_then(|value| value.trim().strip_suffix('%'))
                .and_then(|value| value.parse::<f64>().ok())
            {
                report(if percent < 100.0 {
                    json!({"message":"Downloading video…","fraction":percent/100.0})
                } else {
                    json!({"message":"Finishing video stream…"})
                });
            }
        },
    )?;
    successful(&output)?;
    process::checked(&job.canceled, CANCELED)?;
    ensure!(
        !files.is_empty(),
        "No MP4 video was downloaded from this link."
    );
    let mut seen = HashSet::new();
    let result = (|| {
        let paths: Result<Vec<_>> = files
            .into_iter()
            .map(|file| {
                let file = if file.is_absolute() {
                    file.strip_prefix(directory)?.to_owned()
                } else {
                    file
                };
                ensure!(
                    matches!(file.components().next(), Some(Component::Normal(_)))
                        && file.components().count() == 1
                        && file
                            .extension()
                            .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4")),
                    "No MP4 video was downloaded from this link."
                );
                let path = directory.join(&file);
                ensure!(
                    fs::symlink_metadata(&path)?.file_type().is_file(),
                    "No MP4 video was downloaded from this link."
                );
                Ok((file, path))
            })
            .collect();
        fs::create_dir_all(downloads)?;
        let mut saved = Vec::new();
        for (filename, path) in paths? {
            if seen.insert(path.clone()) {
                match process::checked(&job.canceled, CANCELED)
                    .and_then(|_| save(&path, downloads, &filename))
                {
                    Ok(name) => saved.push(name),
                    Err(error) => {
                        for name in saved {
                            let _ = fs::remove_file(downloads.join(name));
                        }
                        return Err(error);
                    }
                }
            }
        }
        Ok(saved)
    })();
    result
}

pub fn background(
    root: &Path,
    input: &Value,
    downloads: &Path,
    report: &(impl Fn(Value) + Sync),
) -> Result<String> {
    let job = Job::start(root, "background")?;
    let mut options = input.clone();
    let model = model(input["modelId"].as_str().unwrap_or(""))?;
    let file = input["file"].as_str().context("Choose a source video.")?;
    let model_file = root.join(model.file);
    ensure!(
        file_size(&model_file)? == Some(model.asset.size),
        "Set up {} first.",
        model.name
    );
    let extension = match input["mode"].as_str() {
        Some("apng") => "apng",
        Some("transparent") => "webm",
        Some("color" | "video" | "image") => "mp4",
        _ => bail!("Choose an output background."),
    };
    let workspace = tempfile::Builder::new().prefix("job-").tempdir_in(root)?;
    let native = std::env::current_exe()?.with_file_name("dance-deck-media.exe");
    options["model"] = json!(model_file);
    report(json!({"message":format!("Loading {}…",model.name)}));
    let mut start = 0;
    loop {
        let output = workspace
            .path()
            .join(format!("processed-{start}.{extension}"));
        options["output"] = json!(output);
        options["startProvider"] = json!(start);
        let mut active = None;
        let result = process::run(
            process::command(&native)
                .current_dir(workspace.path())
                .arg("background")
                .arg(serde_json::to_string(&options)?),
            Duration::from_secs(24 * 60 * 60),
            &job.canceled,
            CANCELED,
            true,
            |line| {
                if let Ok(value) = serde_json::from_str::<Value>(line) {
                    if let Some(index) = value["inferenceAttempt"]["index"].as_u64() {
                        active = (value["inferenceAttempt"]["canFallback"] == true)
                            .then_some(index as usize);
                    } else {
                        report(value);
                    }
                }
            },
        )?;
        if let Some(index) = active.filter(|_| {
            result
                .status
                .code()
                .is_some_and(|code| (code as u32 >> 30) == 3)
        }) {
            start = index + 1;
            report(json!({"message":"GPU unavailable. Switching processor…"}));
            continue;
        }
        successful(&result)?;
        process::checked(&job.canceled, CANCELED)?;
        fs::create_dir_all(downloads)?;
        let name: String = Path::new(file)
            .file_stem()
            .context("Invalid input filename.")?
            .to_string_lossy()
            .chars()
            .take(140)
            .collect();
        return save(
            &output,
            downloads,
            Path::new(&format!("{name} - background removed.{extension}")),
        );
    }
}

fn successful(output: &process::Output) -> Result<()> {
    if !output.status.success() {
        bail!(
            "{}",
            output
                .stderr
                .lines()
                .next_back()
                .filter(|line| !line.is_empty())
                .unwrap_or("The media tool stopped unexpectedly.")
        );
    }
    Ok(())
}
