use crate::{
    ffmpeg::{self, LOCAL, Tool},
    stripes::{self, Stripes},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use edge_matte::{matte, onnx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    file: PathBuf,
    model: PathBuf,
    output: PathBuf,
    mode: String,
    color: Option<String>,
    background: Option<PathBuf>,
    model_id: String,
    #[serde(default)]
    clean_stripes: bool,
    #[serde(default)]
    fast: bool,
    #[serde(default)]
    preview: bool,
    #[serde(default)]
    start_provider: usize,
}

struct Video {
    width: usize,
    height: usize,
    rate: String,
    fps: f64,
    duration: Option<f64>,
    sar: String,
    alpha_codec: Option<&'static str>,
}

fn ratio(value: &Value, separator: char) -> Option<(&str, &str)> {
    let (a, b) = value.as_str()?.split_once(separator)?;
    let positive = |part: &str| part.parse::<u32>().is_ok_and(|value| value > 0);
    (positive(a) && positive(b)).then_some((a, b))
}

fn probe(exe: &Path, file: &Path) -> Result<Video> {
    let mut process = Tool::start(ffmpeg::command(exe)
        .args(["-v", "error"]).args(LOCAL)
        .args(["-select_streams", "V:0", "-show_entries",
            "stream=codec_name,width,height,avg_frame_rate,r_frame_rate,duration,sample_aspect_ratio:stream_tags=alpha_mode,rotate:stream_side_data=rotation:format=duration",
            "-of", "json", "-i"])
        .arg(file).stdin(Stdio::null()).stdout(Stdio::piped()))?;
    let stdout = process.child.stdout.take().unwrap();
    let output = thread::spawn(move || {
        let mut data = Vec::new();
        stdout.take(2 * 1024 * 1024).read_to_end(&mut data)?;
        Ok::<_, std::io::Error>(data)
    });
    process.finish(Some(Duration::from_secs(15)))?;
    let data: Value = serde_json::from_slice(
        &output
            .join()
            .map_err(|_| anyhow::anyhow!("Could not read FFprobe output."))??,
    )?;
    let stream = &data["streams"][0];
    let rotation = stream["side_data_list"][0]["rotation"]
        .as_i64()
        .or_else(|| stream["tags"]["rotate"].as_str()?.parse().ok())
        .unwrap_or(0);
    let turned = rotation.rem_euclid(180) == 90;
    let dimension = |name| {
        stream[name]
            .as_u64()
            .and_then(|value| usize::try_from(value).ok())
            .filter(|value| *value > 0)
    };
    let (mut width, mut height) = (
        dimension("width").context("Choose a file with a video track.")?,
        dimension("height").context("Choose a file with a video track.")?,
    );
    if turned {
        std::mem::swap(&mut width, &mut height);
    }
    let (n, d) = ratio(&stream["avg_frame_rate"], '/')
        .or_else(|| ratio(&stream["r_frame_rate"], '/'))
        .unwrap_or(("30", "1"));
    let duration = |value: &Value| {
        value
            .as_str()
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value > 0.0)
    };
    let sar = match ratio(&stream["sample_aspect_ratio"], ':') {
        Some((n, d)) if turned => format!("{d}/{n}"),
        Some((n, d)) => format!("{n}/{d}"),
        None => "1".into(),
    };
    let alpha_codec = match (
        stream["tags"]["alpha_mode"].as_str(),
        stream["codec_name"].as_str(),
    ) {
        (Some("1"), Some("vp9")) => Some("libvpx-vp9"),
        (Some("1"), Some("vp8")) => Some("libvpx"),
        _ => None,
    };
    Ok(Video {
        width,
        height,
        rate: format!("{n}/{d}"),
        fps: n.parse::<f64>()? / d.parse::<f64>()?,
        duration: duration(&stream["duration"]).or_else(|| duration(&data["format"]["duration"])),
        sar,
        alpha_codec,
    })
}

fn ffmpeg_base(exe: &Path) -> Command {
    let mut command = ffmpeg::command(exe);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-filter_threads",
        "1",
        "-filter_complex_threads",
        "1",
    ]);
    command
}

fn decode(exe: &Path, file: &Path, video: &Video) -> Result<Tool> {
    let mut command = ffmpeg_base(exe);
    command.args(LOCAL).args(["-threads", "2"]);
    if let Some(codec) = video.alpha_codec {
        command.args(["-c:v", codec]);
    }
    command
        .arg("-i")
        .arg(file)
        .args([
            "-map",
            "0:V:0",
            "-vf",
            &format!("fps={}", video.rate),
            "-c:v",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-threads",
            "1",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
    Tool::start(&mut command)
}

fn encode(exe: &Path, options: &Options, video: &Video, threads: u32) -> Result<Tool> {
    let mut command = ffmpeg_base(exe);
    let apng = options.mode == "apng";
    let transparent = apng || options.mode == "transparent";
    let dimensions = format!("{}x{}", video.width, video.height);
    command.args([
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-video_size",
        &dimensions,
        "-framerate",
        &video.rate,
        "-i",
        "pipe:0",
    ]);
    if let Some(background) = &options.background {
        command.args(LOCAL);
        if options.mode == "image" {
            command.args(["-f", "image2", "-loop", "1"]);
        } else {
            command.args(["-stream_loop", "-1"]);
        }
        command.arg("-i").arg(background);
    }
    command.args(LOCAL).arg("-i").arg(&options.file);
    let mut filter = format!("setsar={}", video.sar);
    if !transparent {
        filter.push_str(",pad=ceil(iw/2)*2:ceil(ih/2)*2");
    }
    if options.background.is_some() {
        let overlay = format!(
            "[1:V:0]fps={},scale={}:{},setsar=1[back];[back][0:v]overlay=shortest=1:format=auto,{filter}[out]",
            video.rate, video.width, video.height
        );
        command.args(["-filter_complex", &overlay, "-map", "[out]"]);
    } else {
        command.args(["-map", "0:v", "-vf", &filter]);
    }
    if apng {
        command.args([
            "-an", "-c:v", "apng", "-pix_fmt", "rgba", "-plays", "0", "-f", "apng",
        ]);
    } else {
        let audio = if options.background.is_some() {
            "2:a:0?"
        } else {
            "1:a:0?"
        };
        command.args(["-map", audio, "-af", "apad", "-shortest"]);
        if transparent {
            let (deadline, speed) = if options.fast {
                ("realtime", "6")
            } else {
                ("good", "4")
            };
            command.args([
                "-c:v",
                "libvpx-vp9",
                "-pix_fmt",
                "yuva420p",
                "-b:v",
                "0",
                "-crf",
                "36",
                "-deadline",
                deadline,
                "-cpu-used",
                speed,
                "-row-mt",
                "1",
                "-lag-in-frames",
                "0",
                "-auto-alt-ref",
                "0",
                "-c:a",
                "libopus",
            ]);
        } else {
            let preset = if options.fast { "ultrafast" } else { "fast" };
            command.args([
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-preset",
                preset,
                "-crf",
                "19",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
            ]);
        }
        command.arg("-threads").arg(threads.to_string());
    }
    Tool::start(
        command
            .arg(&options.output)
            .stdin(Stdio::piped())
            .stdout(Stdio::null()),
    )
}

#[derive(Clone, Copy)]
struct Sample {
    low: usize,
    high: usize,
    fraction: f64,
}

impl Sample {
    fn nearest(self) -> usize {
        if self.fraction < 0.5 {
            self.low
        } else {
            self.high
        }
    }
}

fn sample_axis(source: usize, target: usize, offset: usize) -> Vec<Sample> {
    (0..target)
        .map(|index| {
            let position = ((index as f64 + 0.5) * source as f64 / target as f64 - 0.5).max(0.0);
            let low = position as usize;
            Sample {
                low: low + offset,
                high: (low + 1).min(source - 1) + offset,
                fraction: position.fract(),
            }
        })
        .collect()
}

fn bilinear(x: Sample, y: Sample, sample: impl Fn(usize, usize) -> f64) -> f64 {
    let line = |row| {
        let left = sample(x.low, row);
        left + (sample(x.high, row) - left) * x.fraction
    };
    let upper = line(y.low);
    upper + (line(y.high) - upper) * y.fraction
}

fn pixel(frame: &[u8], width: usize, x: usize, y: usize) -> &[u8] {
    let index = (y * width + x) * 4;
    &frame[index..index + 4]
}

struct Geometry {
    size: usize,
    x: usize,
    y: usize,
    input_columns: Vec<Sample>,
    input_rows: Vec<Sample>,
    mask_columns: Vec<Sample>,
    mask_rows: Vec<Sample>,
    normalize: [[f32; 256]; 3],
}

impl Geometry {
    fn new(video: &Video, anime: bool, ben2: bool) -> Self {
        let size = if anime || ben2 { 1024 } else { 512 };
        let [width, height] = if anime {
            let longest = video.width.max(video.height);
            [video.width, video.height].map(|dimension| (size * dimension / longest).max(1))
        } else {
            [size, size]
        };
        let (x, y) = ((size - width) / 2, (size - height) / 2);
        let means = [0.485, 0.456, 0.406];
        let deviations = [0.229, 0.224, 0.225];
        let normalize = std::array::from_fn(|channel| {
            std::array::from_fn(|sample| {
                let value = sample as f64 / 255.0;
                (if anime || ben2 {
                    value
                } else {
                    (value - means[channel]) / deviations[channel]
                }) as f32
            })
        });
        Self {
            size,
            x,
            y,
            normalize,
            input_columns: sample_axis(video.width, width, 0),
            input_rows: sample_axis(video.height, height, 0),
            mask_columns: sample_axis(width, video.width, x),
            mask_rows: sample_axis(height, video.height, y),
        }
    }

    fn model_input(
        &self,
        frame: &[u8],
        width: usize,
        stripes: Option<&Stripes>,
        tensor: &mut [f32],
    ) {
        let pixels = self.size * self.size;
        for (y, &row) in self.input_rows.iter().enumerate() {
            for (x, &column) in self.input_columns.iter().enumerate() {
                let (nx, ny) = (column.nearest(), row.nearest());
                let striped =
                    stripes.is_some_and(|s| s.matches(pixel(frame, width, nx, ny), nx, ny));
                for (channel, normalize) in self.normalize.iter().enumerate() {
                    let value = if striped {
                        112
                    } else {
                        bilinear(column, row, |x, y| {
                            f64::from(pixel(frame, width, x, y)[channel])
                        })
                        .round() as usize
                    };
                    tensor[channel * pixels + (y + self.y) * self.size + x + self.x] =
                        normalize[value];
                }
            }
        }
    }

    fn alpha(&self, predictions: &[f32], output: &mut [f32]) {
        let width = self.mask_columns.len();
        for (y, &row) in self.mask_rows.iter().enumerate() {
            for (x, &column) in self.mask_columns.iter().enumerate() {
                let value = bilinear(column, row, |x, y| {
                    f64::from(predictions[y * self.size + x])
                });
                output[y * width + x] = ((value - 0.15) / 0.7).clamp(0.0, 1.0) as f32;
            }
        }
    }
}

struct Border {
    rows: usize,
    cells: Vec<bool>,
}

impl Border {
    const COLUMNS: usize = 240;

    fn detect(frame: &[u8], width: usize, height: usize) -> Self {
        let columns = Self::COLUMNS;
        let rows = ((columns * height + width / 2) / width).max(2);
        let mut counts = HashMap::<[u8; 3], (usize, usize)>::new();
        let mut sample = |x, y| {
            let p = pixel(frame, width, x, y);
            let first = counts.len();
            counts
                .entry([p[0] >> 4, p[1] >> 4, p[2] >> 4])
                .or_insert((0, first))
                .0 += 1;
        };
        for x in (0..width).step_by((width / columns).max(1)) {
            sample(x, 0);
            sample(x, height - 1);
        }
        for y in (0..height).step_by((height / rows).max(1)) {
            sample(0, y);
            sample(width - 1, y);
        }
        let mut palette: Vec<_> = counts.into_iter().collect();
        palette.sort_unstable_by_key(|entry| (std::cmp::Reverse(entry.1.0), entry.1.1));
        let palette: Vec<_> = palette
            .into_iter()
            .take(6)
            .map(|(rgb, _)| rgb.map(|v| i32::from(v) * 16 + 8))
            .collect();
        let mut cells = vec![false; columns * rows];
        let mut visited = vec![false; cells.len()];
        let mut queue = VecDeque::new();
        for x in 0..columns {
            queue.push_back((x, 0));
            queue.push_back((x, rows - 1));
        }
        for y in 0..rows {
            queue.push_back((0, y));
            queue.push_back((columns - 1, y));
        }
        while let Some((x, y)) = queue.pop_front() {
            let i = y * columns + x;
            if std::mem::replace(&mut visited[i], true) {
                continue;
            }
            let p = pixel(
                frame,
                width,
                (2 * x + 1) * width / (2 * columns),
                (2 * y + 1) * height / (2 * rows),
            );
            if palette.iter().any(|rgb| {
                p[..3]
                    .iter()
                    .zip(rgb)
                    .map(|(&v, &c)| (i32::from(v) - c).pow(2))
                    .sum::<i32>()
                    < 46 * 46
            }) {
                cells[i] = true;
                if x > 0 {
                    queue.push_back((x - 1, y));
                }
                if y > 0 {
                    queue.push_back((x, y - 1));
                }
                if x + 1 < columns {
                    queue.push_back((x + 1, y));
                }
                if y + 1 < rows {
                    queue.push_back((x, y + 1));
                }
            }
        }
        Self { rows, cells }
    }

    fn matches(&self, width: usize, height: usize, x: usize, y: usize) -> bool {
        self.cells[y * self.rows / height * Self::COLUMNS + x * Self::COLUMNS / width]
    }
}

fn moved(
    frame: &[u8],
    video: &Video,
    stripes: Option<&Stripes>,
    reference: &[[u8; 4]],
    samples: &mut [[u8; 4]],
) -> bool {
    let (mut changed, mut comparable) = (0, 0);
    for (index, (sample, previous)) in samples.iter_mut().zip(reference).enumerate() {
        let x = (2 * (index % 32) + 1) * video.width / 64;
        let y = (2 * (index / 32) + 1) * video.height / 48;
        let p = pixel(frame, video.width, x, y);
        *sample = [
            p[0],
            p[1],
            p[2],
            u8::from(stripes.is_some_and(|s| s.likely_background(p, x, y))),
        ];
        if sample[3] != 0 && previous[3] != 0 {
            continue;
        }
        comparable += 1;
        changed +=
            usize::from((0..3).any(|channel| sample[channel].abs_diff(previous[channel]) >= 38));
    }
    changed as f64 >= (comparable as f64 * 0.065).max(10.0)
}

fn preview(frame: &[u8], video: &Video, number: usize) -> Value {
    let scale = (192.0 / video.width.max(video.height) as f64).min(1.0);
    let [width, height] = [video.width, video.height]
        .map(|dimension| (dimension as f64 * scale).round().max(1.0) as usize);
    let mut rgba = Vec::with_capacity(width * height * 4);
    for y in 0..height {
        for x in 0..width {
            rgba.extend_from_slice(pixel(
                frame,
                video.width,
                (2 * x + 1) * video.width / (2 * width),
                (2 * y + 1) * video.height / (2 * height),
            ));
        }
    }
    json!({"width":width,"height":height,"rgba":STANDARD.encode(rgba),"number":number})
}

const PROVIDERS: [&str; 4] = ["GPU (DirectML)", "GPU (DirectML)", "GPU (WebGPU)", "CPU"];

struct Inference<'a> {
    runtime: &'a Path,
    model: &'a Path,
    threads: u32,
    size: usize,
}

impl Inference<'_> {
    fn open(
        &self,
        start: usize,
        input: &[f32],
        output: &mut [f32],
        report: &impl Fn(Value) -> Result<()>,
    ) -> Result<(onnx::Session, usize)> {
        let mut failures = Vec::new();
        for (index, provider) in PROVIDERS.iter().enumerate().skip(start) {
            report(
                json!({"inferenceAttempt":{"index":index,"canFallback":index + 1 < PROVIDERS.len()}}),
            )?;
            let attempt = onnx::open(self.runtime, self.model, index as u32, self.threads)
                .and_then(|mut session| {
                    onnx::predict(&mut session, self.size, input, output)?;
                    Ok(session)
                });
            match attempt {
                Ok(session) => return Ok((session, index)),
                Err(error) => failures.push(format!("{provider}: {error}")),
            }
        }
        bail!("Could not start the AI processor. {}", failures.join(" "))
    }
}

pub fn run(root: &Path, options: Options, report: impl Fn(Value) -> Result<()>) -> Result<()> {
    let ffmpeg = root.join("media-bin/ffmpeg.exe");
    let video = probe(&root.join("media-bin/ffprobe.exe"), &options.file)?;
    let pixels = video
        .width
        .checked_mul(video.height)
        .filter(|value| *value <= 64_000_000)
        .context("The video frame is too large.")?;
    let threads = std::thread::available_parallelism()
        .map_or(1, |cores| (cores.get() as u32 / 2).clamp(1, 4));
    let anime = options.model_id == "anime";
    let ben2 = options.model_id == "ben2";
    let geometry = Geometry::new(&video, anime, ben2);
    let model_pixels = geometry.size * geometry.size;
    let mut tensor = vec![0.0; model_pixels * 3];
    let mut mask = vec![0.0; model_pixels];
    let inference = Inference {
        runtime: &root.join("onnxruntime/onnxruntime.dll"),
        model: &options.model,
        threads,
        size: geometry.size,
    };
    let (session, mut provider) =
        inference.open(options.start_provider, &tensor, &mut mask, &report)?;
    let mut session = Some(session);
    let mut decoder = decode(&ffmpeg, &options.file, &video)?;
    let mut encoder = encode(&ffmpeg, &options, &video, threads)?;
    let mut input = decoder.child.stdout.take().unwrap();
    let mut output = encoder.child.stdin.take().unwrap();
    let fill = if options.mode == "color" {
        let color = options
            .color
            .as_deref()
            .and_then(|value| value.strip_prefix('#'))
            .context("Choose a background color.")?;
        ensure!(
            color.len() == 6 && color.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "Choose a background color."
        );
        let rgb = u32::from_str_radix(color, 16)?.to_be_bytes();
        Some([rgb[1], rgb[2], rgb[3]])
    } else {
        None
    };
    let cleanup = !anime && !ben2 && matches!(options.mode.as_str(), "apng" | "transparent");
    let mut history = None;
    let mut reference = vec![[0; 4]; 32 * 24];
    let mut samples = vec![[0; 4]; reference.len()];
    let mut rgba = vec![0; pixels * 4];
    let mut cutout = vec![0; pixels * 4];
    let mut alpha = vec![0.0; pixels];
    let mut excluded = vec![0; pixels];
    let mut scratch = vec![0; pixels];
    let mut next_mask = 0;
    let stride = if options.fast {
        (video.fps / 4.0).ceil() as usize
    } else if video.fps > 40.0 {
        2
    } else {
        1
    };
    let expected = video
        .duration
        .map(|duration| (duration * video.fps).round().max(1.0) as usize);
    let mut processed = 0;
    let mut reported = 0;
    let mut last_report = None;
    let mut began = None;
    report(json!({"message":format!("Removing the background on {}…", PROVIDERS[provider])}))?;
    while ffmpeg::frame(&mut input, &mut rgba)? {
        history = if options.clean_stripes {
            stripes::detect(&rgba, video.width, video.height, history.as_ref())
        } else {
            None
        };
        let stripes = history.as_ref();
        let motion = options.fast
            && options.clean_stripes
            && moved(&rgba, &video, stripes, &reference, &mut samples);
        if next_mask == 0 || motion || (stripes.is_some() && !options.fast) {
            reference.copy_from_slice(&samples);
            geometry.model_input(&rgba, video.width, stripes, &mut tensor);
            if let Err(error) =
                onnx::predict(session.as_mut().unwrap(), geometry.size, &tensor, &mut mask)
            {
                if provider + 1 == PROVIDERS.len() {
                    return Err(error);
                }
                report(json!({"message":"GPU unavailable. Switching processor…"}))?;
                drop(session.take());
                let (next, index) = inference.open(provider + 1, &tensor, &mut mask, &report)?;
                session = Some(next);
                provider = index;
            }
            if provider + 1 < PROVIDERS.len() {
                thread::sleep(Duration::from_millis(12));
            }
            if ben2 {
                let (min, max) = mask
                    .iter()
                    .copied()
                    .fold((f32::INFINITY, f32::NEG_INFINITY), |(min, max), value| {
                        (min.min(value), max.max(value))
                    });
                let range = max - min;
                ensure!(range.is_finite(), "BEN2 returned an invalid mask.");
                if range > 0.0 {
                    mask.iter_mut()
                        .for_each(|value| *value = (*value - min) / range);
                }
            } else if !anime {
                mask.iter_mut()
                    .for_each(|value| *value = (1.0 / (1.0 + (-f64::from(*value)).exp())) as f32);
            }
            geometry.alpha(&mask, &mut alpha);
            next_mask = if stripes.is_some() && !options.fast {
                1
            } else {
                stride
            };
        }
        next_mask -= 1;
        if cleanup || stripes.is_some() {
            let border = cleanup.then(|| Border::detect(&rgba, video.width, video.height));
            for (i, (excluded, &alpha)) in excluded.iter_mut().zip(&alpha).enumerate() {
                let (x, y) = (i % video.width, i / video.width);
                *excluded = u8::from(
                    alpha > 0.0
                        && ((alpha < 0.995
                            && border
                                .as_ref()
                                .is_some_and(|b| b.matches(video.width, video.height, x, y)))
                            || stripes.is_some_and(|s| s.matches(&rgba[i * 4..i * 4 + 4], x, y))),
                );
            }
        } else if options.clean_stripes {
            excluded.fill(0);
        }
        matte(
            &rgba,
            &mut cutout,
            &alpha,
            &excluded,
            &mut scratch,
            [video.width, video.height],
            fill,
        );
        if let Err(error) = output.write_all(&cutout) {
            drop(output);
            let _ = decoder.child.kill();
            encoder.finish(Some(Duration::from_secs(10)))?;
            return Err(error.into());
        }
        processed += 1;
        let now = Instant::now();
        let elapsed = now.duration_since(*began.get_or_insert(now)).as_secs_f64();
        if last_report.is_some_and(|time| now.duration_since(time) < Duration::from_millis(750))
            && Some(processed) != expected
        {
            continue;
        }
        last_report = Some(now);
        reported = processed;
        let fps = if elapsed > 0.0 {
            (processed - 1) as f64 / elapsed
        } else {
            0.0
        };
        let speed = if fps > 0.0 {
            format!(" · {fps:.1} fps")
        } else {
            String::new()
        };
        let plural = if processed == 1 { "" } else { "s" };
        report(json!({
            "message":format!("Processed {processed} frame{plural} ({}){speed}",PROVIDERS[provider]),
            "preview":options.preview.then(|| preview(&cutout,&video,processed)),
            "fraction":expected.map(|total| (processed as f64 / total as f64).min(0.98)),
            "remaining":expected.filter(|_| fps > 0.0).map(|total| total.saturating_sub(processed) as f64 / fps)
        }))?;
    }
    drop(output);
    decoder.finish(Some(Duration::from_secs(10)))?;
    encoder.finish(None)?;
    ensure!(processed > 0, "There are no video frames to process.");
    if options.preview && reported != processed {
        report(
            json!({"message":"Finishing export…","fraction":0.99,"preview":preview(&cutout,&video,processed)}),
        )?;
    }
    Ok(())
}
