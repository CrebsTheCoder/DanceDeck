use crate::{library, process, profile};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

const PAUSED: &str = "Preview paused.";
const LOCAL: [&str; 2] = ["-protocol_whitelist", "file,pipe"];
type JobResult = std::result::Result<Value, String>;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum JobKind {
    Playback,
    Poster,
    Preview,
}

struct Job {
    kind: JobKind,
    canceled: AtomicBool,
    result: Mutex<Option<JobResult>>,
}

#[derive(Default)]
struct Queue {
    waiting: Vec<Arc<Job>>,
    jobs: HashMap<String, Arc<Job>>,
    running: usize,
    generation: usize,
}

pub struct Cache {
    root: PathBuf,
    ffmpeg: PathBuf,
    ffprobe: PathBuf,
    capacity: usize,
    threads: usize,
    queue: Mutex<Queue>,
    changed: Condvar,
}

static CACHES: LazyLock<Mutex<HashMap<PathBuf, Arc<Cache>>>> = LazyLock::new(Mutex::default);

pub fn at(root: &Path) -> Result<Arc<Cache>> {
    let executable = std::env::current_exe()?;
    let directory = executable
        .parent()
        .context("The backend directory is unavailable.")?;
    let mut caches = CACHES.lock().unwrap();
    Ok(caches
        .entry(root.to_owned())
        .or_insert_with(|| Arc::new(Cache::new(root, directory)))
        .clone())
}

#[cfg(windows)]
fn enough_memory() -> bool {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..unsafe { std::mem::zeroed() }
    };
    unsafe { GlobalMemoryStatusEx(&mut status) != 0 && status.ullTotalPhys >= 8 * (1 << 30) }
}

#[cfg(not(windows))]
fn enough_memory() -> bool {
    false
}

impl Cache {
    pub fn generation(&self) -> usize {
        self.queue.lock().unwrap().generation
    }

    pub fn invalidate_previews(&self) {
        self.cancel_previews(self.generation().saturating_add(1));
    }

    fn new(root: &Path, application: &Path) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, |value| value.get());
        let capacity = if cores >= 6 && enough_memory() { 2 } else { 1 };
        Self {
            root: root.to_owned(),
            ffmpeg: application.join("media-bin/ffmpeg.exe"),
            ffprobe: application.join("media-bin/ffprobe.exe"),
            capacity,
            threads: (cores.saturating_sub(2).max(1) / capacity).clamp(1, 6),
            queue: Mutex::default(),
            changed: Condvar::new(),
        }
    }

    pub fn cancel_previews(&self, generation: usize) {
        let mut queue = self.queue.lock().unwrap();
        queue.generation = queue.generation.max(generation);
        for job in queue.jobs.values() {
            if job.kind != JobKind::Playback {
                job.canceled.store(true, Ordering::Relaxed);
            }
        }
        self.changed.notify_all();
    }

    fn enqueue(
        &self,
        key: &str,
        kind: JobKind,
        cost: usize,
        generation: usize,
        action: impl FnOnce(&AtomicBool) -> Result<Value>,
    ) -> Result<Value> {
        let mut queue = self.queue.lock().unwrap();
        while queue
            .jobs
            .get(key)
            .is_some_and(|job| job.canceled.load(Ordering::Relaxed))
        {
            queue = self.changed.wait(queue).unwrap();
        }
        if kind != JobKind::Playback && queue.generation > generation {
            bail!("{PAUSED}");
        }
        if let Some(job) = queue
            .jobs
            .get(key)
            .filter(|job| !job.canceled.load(Ordering::Relaxed))
            .cloned()
        {
            loop {
                if let Some(result) = job.result.lock().unwrap().as_ref() {
                    return result.clone().map_err(anyhow::Error::msg);
                }
                process::checked(&job.canceled, PAUSED)?;
                queue = self.changed.wait(queue).unwrap();
            }
        }
        let job = Arc::new(Job {
            kind,
            canceled: AtomicBool::new(false),
            result: Mutex::new(None),
        });
        queue.jobs.insert(key.to_owned(), job.clone());
        let index = queue.waiting.partition_point(|other| other.kind <= kind);
        queue.waiting.insert(index, job.clone());
        let cost = cost.min(self.capacity);
        loop {
            if job.canceled.load(Ordering::Relaxed) {
                queue.waiting.retain(|other| !Arc::ptr_eq(other, &job));
                if queue
                    .jobs
                    .get(key)
                    .is_some_and(|current| Arc::ptr_eq(current, &job))
                {
                    queue.jobs.remove(key);
                }
                self.changed.notify_all();
                bail!("{PAUSED}");
            }
            if queue.running + cost <= self.capacity
                && queue
                    .waiting
                    .first()
                    .is_some_and(|first| Arc::ptr_eq(first, &job))
            {
                queue.waiting.remove(0);
                queue.running += cost;
                break;
            }
            queue = self.changed.wait(queue).unwrap();
        }
        drop(queue);
        self.changed.notify_all();
        let result = action(&job.canceled).map_err(|error| error.to_string());
        let mut queue = self.queue.lock().unwrap();
        queue.running -= cost;
        if queue
            .jobs
            .get(key)
            .is_some_and(|current| Arc::ptr_eq(current, &job))
        {
            queue.jobs.remove(key);
        }
        *job.result.lock().unwrap() = Some(result.clone());
        self.changed.notify_all();
        result.map_err(anyhow::Error::msg)
    }

    pub fn media(
        &self,
        kind: JobKind,
        file: &Path,
        fps: f64,
        edge: usize,
        generation: usize,
        progress: &(impl Fn(f64) + Sync),
    ) -> Result<Value> {
        let extension = file
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let video = matches!(extension.as_str(), "mp4" | "webm" | "m4v");
        let format = extension.to_ascii_uppercase();
        if kind == JobKind::Preview && extension == "webp" {
            return Ok(json!({"file":file,"originalFormat":format}));
        }
        if kind == JobKind::Playback && video {
            return Ok(
                json!({"file":file,"format":extension,"originalFormat":format,"frameCount":0,"baseFPS":0}),
            );
        }
        let speed = if !video && fps > 0.0 { fps } else { 0.0 };
        let edge = if kind == JobKind::Playback {
            edge.clamp(384, 4096)
        } else if edge == 256 {
            256
        } else {
            176
        };
        let sharp = edge == 256;
        let (suffix, output) = match kind {
            JobKind::Poster if extension == "webm" => ("poster256-webm-alpha".into(), "png"),
            JobKind::Poster => ("poster256".into(), "png"),
            JobKind::Preview if sharp => (format!("library-webp-v3-256-{speed}"), "webp"),
            JobKind::Preview => (format!("library-webp-v2-{speed}"), "webp"),
            JobKind::Playback => (format!("alpha-v6-fast-{edge}"), "webm"),
        };
        let stat = fs::metadata(file)?;
        let key = library::digest(&format!(
            "{}|{}|{}|v1|{suffix}",
            file.to_string_lossy().to_lowercase(),
            stat.len(),
            library::milliseconds(stat.modified()?)
        ));
        let target = self.root.join(format!("{key}.{output}"));
        let meta = self.root.join(format!("{key}.json"));
        let cached = || -> Option<Value> {
            if !target.is_file() {
                return None;
            }
            if kind == JobKind::Poster {
                return Some(json!(target));
            }
            let mut value: Value = serde_json::from_slice(&fs::read(&meta).ok()?).ok()?;
            value["file"] = json!(target);
            Some(value)
        };
        if let Some(value) = cached() {
            return Ok(value);
        }
        let cost = if kind == JobKind::Playback && edge > 768 {
            2
        } else {
            1
        };
        self.enqueue(&key, kind, cost, generation, |canceled| {
            if let Some(value) = cached() { return Ok(value); }
            fs::create_dir_all(&self.root)?;
            let temporary = tempfile::Builder::new().prefix("prepare-").suffix(".part").tempfile_in(&self.root)?.into_temp_path();
            let mut command = process::command(&self.ffmpeg);
            command.args(["-hide_banner", "-loglevel", "info", "-nostdin", "-y", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1"]).args(LOCAL);
            if let Some(codec) = self.webm_codec(file, canceled) { command.args(["-c:v", codec]); }
            command.arg("-i").arg(file);
            let metadata = match kind {
                JobKind::Poster => {
                    command.args(["-frames:v","1","-vf","scale=256:256:force_original_aspect_ratio=decrease",
                        "-threads","1","-c:v","png","-f","image2"]).arg(&temporary);
                    prepare(&mut command, canceled, 0, None, &|_| {})?;
                    temporary.persist(&target)?;
                    return Ok(json!(target));
                }
                JobKind::Preview => {
                    let timing = self.timing(file, video, canceled);
                    let extra = if sharp { ":flags=lanczos" } else { "" };
                    let mut filters = format!("scale=w='min({edge},iw)':h='min({edge},ih)':force_original_aspect_ratio=decrease{extra},setsar=1");
                    if let Some(rate) = timing.as_ref().and_then(|timing| timing["rate"].as_f64()).filter(|_| speed > 0.0) {
                        filters.push_str(&format!(",setpts=PTS*{}", (rate / speed).clamp(0.0625,10.0)));
                    }
                    filters.push_str(",fps=12:eof_action=pass,format=bgra");
                    command.args(["-map","0:V:0","-an","-vf",&filters,"-frames:v","72","-c:v","libwebp_anim",
                        "-quality",if sharp {"82"} else {"68"},"-compression_level","3","-threads","1","-loop","0","-f","webp"]).arg(&temporary);
                    prepare(&mut command, canceled, 0, None, &|_| {})?;
                    let frame_count = webp_frames(&temporary)?;
                    let format = if extension == "png" && (frame_count > 1 || timing.as_ref().is_some_and(|value| value["rate"].is_number())) { "APNG" } else { &format };
                    json!({"sourceTiming":timing,"originalFormat":format,"frameCount":frame_count})
                }
                JobKind::Playback => {
                    let timing = self.timing(file, video, canceled);
                    let total = if matches!(extension.as_str(), "apng" | "png") { png_frames(file).unwrap_or(0) } else { 0 };
                    let source_rate = timing.as_ref().and_then(|value| value["rate"].as_f64());
                    let duration = timing.as_ref().and_then(|value| value["duration"].as_f64());
                    progress(0.03);
                    let filters = format!("[0:v]scale=w='min({edge},iw)':h='min({edge},ih)':force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,split[c][a];[c]format=yuv444p[rgb];[a]alphaextract,format=yuv444p[mask];[rgb][mask]hstack=inputs=2,setsar=1[out]");
                    command.args(["-an","-filter_complex",&filters,"-map","[out]","-c:v","libvpx-vp9","-b:v","0","-lossless","0","-crf","12",
                        "-deadline","realtime","-cpu-used","8","-row-mt","1","-tile-columns",if edge > 768 && self.threads >= 4 {"1"} else {"0"},
                        "-threads",&self.threads.to_string(),"-lag-in-frames","0","-auto-alt-ref","0","-fps_mode","passthrough","-progress","pipe:1","-f","webm"]).arg(&temporary);
                    let (frames, time) = prepare(&mut command, canceled, total, duration, progress)?;
                    let frames = frames.max(1);
                    let duration = duration.unwrap_or(time + source_rate.map_or(0.0, |value| 1.0/value));
                    let format = if extension == "png" && frames > 1 { "APNG" } else { &format };
                    json!({"packedAlpha":true,"format":"webm","originalFormat":format,"frameCount":frames,
                        "baseFPS":if duration > 0.0 {frames as f64 / duration} else {0.0}})
                }
            };
            process::checked(canceled, PAUSED)?;
            temporary.persist(&target)?;
            profile::write(&meta,&metadata)?;
            let mut result = metadata;
            result["file"] = json!(target);
            Ok(result)
        })
    }

    pub fn webm_codec(&self, file: &Path, canceled: &AtomicBool) -> Option<&'static str> {
        if !file.extension()?.to_str()?.eq_ignore_ascii_case("webm") {
            return None;
        }
        let data = self.probe(
            file,
            &["-show_entries", "stream=codec_name:stream_tags=alpha_mode"],
            canceled,
        )?;
        let stream = &data["streams"][0];
        match (
            stream["tags"]["alpha_mode"].as_str(),
            stream["codec_name"].as_str(),
        ) {
            (Some("1"), Some("vp9")) => Some("libvpx-vp9"),
            (Some("1"), Some("vp8")) => Some("libvpx"),
            _ => None,
        }
    }

    fn probe(&self, file: &Path, args: &[&str], canceled: &AtomicBool) -> Option<Value> {
        let output = process::capture(
            process::command(&self.ffprobe)
                .args(["-v", "error"])
                .args(LOCAL)
                .args(["-select_streams", "V:0"])
                .args(args)
                .args(["-of", "json", "-i"])
                .arg(file),
            8,
            canceled,
            PAUSED,
        )
        .ok()?;
        serde_json::from_str(&output).ok()
    }

    fn timing(&self, file: &Path, video: bool, canceled: &AtomicBool) -> Option<Value> {
        if video {
            let data = self.probe(file, &["-show_entries", "stream=avg_frame_rate"], canceled)?;
            let (a, b) = data["streams"][0]["avg_frame_rate"]
                .as_str()?
                .split_once('/')?;
            let rate = a.parse::<f64>().ok()? / b.parse::<f64>().ok()?;
            return (rate.is_finite() && rate > 0.0).then(|| json!({"rate":rate,"average":true}));
        }
        let data = self.probe(
            file,
            &["-show_packets", "-show_entries", "packet=duration_time"],
            canceled,
        )?;
        let packets = data["packets"].as_array()?;
        if packets.len() == 1 {
            return Some(json!({"still":true}));
        }
        let durations: Option<Vec<f64>> = packets
            .iter()
            .map(|packet| {
                packet["duration_time"]
                    .as_str()?
                    .parse()
                    .ok()
                    .filter(|value: &f64| *value > 0.0 && value.is_finite())
            })
            .collect();
        let durations = durations?;
        if durations.is_empty() {
            return None;
        }
        let seconds: f64 = durations.iter().sum();
        let average = durations
            .iter()
            .any(|value| (value - durations[0]).abs() > 0.00001);
        Some(json!({"rate":durations.len() as f64 / seconds,"average":average,"duration":seconds}))
    }
}

fn prepare(
    command: &mut std::process::Command,
    canceled: &AtomicBool,
    total: u32,
    duration: Option<f64>,
    report: &(impl Fn(f64) + Sync),
) -> Result<(u32, f64)> {
    let (mut frames, mut time) = (0, 0.0);
    let result = process::run(
        command,
        Duration::from_secs(300),
        canceled,
        PAUSED,
        false,
        |line| {
            if let Some(value) = line
                .strip_prefix("frame=")
                .and_then(|value| value.parse::<u32>().ok())
            {
                frames = value;
                if total > 0 {
                    report((value as f64 / total as f64).min(0.98));
                }
            }
            if let Some(value) = line
                .strip_prefix("out_time_us=")
                .and_then(|value| value.parse::<f64>().ok())
            {
                time = value / 1e6;
                if let Some(duration) = duration.filter(|_| total == 0) {
                    report((time / duration).clamp(0.0, 0.98));
                }
            }
        },
    )?;
    if !result.status.success() {
        bail!("Could not prepare this animation. {}", result.stderr);
    }
    Ok((frames, time))
}

fn webp_frames(path: &Path) -> Result<u32> {
    let mut file = fs::File::open(path)?;
    let end = file.metadata()?.len();
    file.seek(SeekFrom::Start(12))?;
    let mut count = 0;
    let mut chunk = [0; 8];
    while file.stream_position()? + 8 <= end {
        file.read_exact(&mut chunk)?;
        count += u32::from(&chunk[..4] == b"ANMF");
        let size = u64::from(u32::from_le_bytes(chunk[4..].try_into().unwrap()));
        file.seek(SeekFrom::Current((size + size % 2) as i64))?;
    }
    Ok(count.max(1))
}

fn png_frames(path: &Path) -> Result<u32> {
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(65536).read_to_end(&mut bytes)?;
    let mut offset = 8;
    while offset + 12 <= bytes.len() {
        let length = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        if length == 8 && &bytes[offset + 4..offset + 8] == b"acTL" && offset + 16 <= bytes.len() {
            return Ok(u32::from_be_bytes(
                bytes[offset + 8..offset + 12].try_into().unwrap(),
            ));
        }
        offset += 12 + length;
    }
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Instant};

    fn cache(capacity: usize) -> Cache {
        Cache {
            capacity,
            ..Cache::new(Path::new("unused"), Path::new("unused"))
        }
    }

    fn wait_for_queue(cache: &Cache, length: usize) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while cache.queue.lock().unwrap().waiting.len() != length {
            assert!(Instant::now() < deadline, "Work did not enter the queue");
            thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn prioritizes_playback_within_the_memory_budget() {
        let cache = cache(2);
        thread::scope(|scope| {
            let (started, observed) = mpsc::channel();
            let (release_first, first) = mpsc::channel();
            let (release_second, second) = mpsc::channel();
            let (release_heavy, heavy) = mpsc::channel();
            for (key, gate) in [("first", first), ("second", second)] {
                let started = started.clone();
                let cache = &cache;
                scope.spawn(move || {
                    cache
                        .enqueue(key, JobKind::Playback, 1, 0, |_| {
                            started.send(key)?;
                            gate.recv_timeout(Duration::from_secs(3))?;
                            Ok(Value::Null)
                        })
                        .unwrap()
                });
            }
            for _ in 0..2 {
                observed.recv_timeout(Duration::from_secs(3)).unwrap();
            }
            let cache_ref = &cache;
            let started_poster = started.clone();
            let poster = scope.spawn(move || {
                cache_ref.enqueue("poster", JobKind::Poster, 1, 0, |_| {
                    started_poster.send("poster")?;
                    Ok(Value::Null)
                })
            });
            wait_for_queue(&cache, 1);
            let cache_ref = &cache;
            let started_heavy = started.clone();
            let desktop = scope.spawn(move || {
                cache_ref.enqueue("heavy", JobKind::Playback, 2, 0, |_| {
                    started_heavy.send("heavy")?;
                    heavy.recv_timeout(Duration::from_secs(3))?;
                    Ok(Value::Null)
                })
            });
            wait_for_queue(&cache, 2);
            release_first.send(()).unwrap();
            assert!(observed.recv_timeout(Duration::from_millis(60)).is_err());
            release_second.send(()).unwrap();
            assert_eq!(
                observed.recv_timeout(Duration::from_secs(3)).unwrap(),
                "heavy"
            );
            release_heavy.send(()).unwrap();
            assert_eq!(
                observed.recv_timeout(Duration::from_secs(3)).unwrap(),
                "poster"
            );
            poster.join().unwrap().unwrap();
            desktop.join().unwrap().unwrap();
        });
        assert_eq!(cache.queue.lock().unwrap().running, 0);
    }

    #[test]
    fn cancels_running_and_queued_previews_and_accepts_new_requests() {
        let cache = cache(1);
        thread::scope(|scope| {
            let (started, observed) = mpsc::channel();
            let (release, released) = mpsc::channel();
            let cache_ref = &cache;
            let active = scope.spawn(move || {
                cache_ref.enqueue("poster", JobKind::Poster, 1, 0, |canceled| {
                    started.send(())?;
                    released.recv_timeout(Duration::from_secs(3))?;
                    process::checked(canceled, PAUSED)?;
                    Ok(Value::Null)
                })
            });
            observed.recv_timeout(Duration::from_secs(3)).unwrap();
            let queued = scope.spawn(|| {
                cache.enqueue("preview", JobKind::Preview, 1, 0, |_| {
                    panic!("The canceled preview ran");
                })
            });
            wait_for_queue(&cache, 1);
            cache.cancel_previews(1);
            release.send(()).unwrap();
            assert_eq!(active.join().unwrap().unwrap_err().to_string(), PAUSED);
            assert_eq!(queued.join().unwrap().unwrap_err().to_string(), PAUSED);
        });
        assert_eq!(
            cache
                .enqueue("poster", JobKind::Poster, 1, 1, |_| Ok(json!(42)))
                .unwrap(),
            json!(42)
        );
    }
}
