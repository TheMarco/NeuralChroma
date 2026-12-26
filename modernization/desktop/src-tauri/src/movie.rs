// SPDX-License-Identifier: GPL-3.0-or-later
use super::movie_process::{Job, Registration};
use serde::Deserialize;
use std::time::Duration;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Deserialize)]
pub(crate) struct Project {
    clips: Vec<Clip>,
    width: u32,
    height: u32,
    fps: u32,
}
#[derive(Deserialize)]
struct Clip {
    path: String,
    kind: String,
    start: f64,
    end: f64,
    offset: f64,
    volume: f64,
    fade: f64,
}

fn binary(name: &str) -> Result<Command, String> {
    for root in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let path = Path::new(root).join(name);
        if path.is_file() {
            return Ok(Command::new(path));
        }
    }
    Err("Video Timeline requires FFmpeg and ffprobe. Install FFmpeg on this Mac first.".into())
}
struct Media {
    file: PathBuf,
    duration: f64,
    audio: bool,
}
fn inspect(job: &Job, path: &str, kind: &str) -> Result<Media, String> {
    let file = Path::new(path);
    if !file.is_absolute() || !file.is_file() || !matches!(kind, "video" | "audio") {
        return Err("Choose a local video or audio file.".into());
    }
    let output = job.run(
        binary("ffprobe")?
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-format_whitelist",
                "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,wav,flac,ogg,mp3,aiff,aac",
                "-show_entries",
                "format=duration:stream=codec_type",
                "-of",
                "json",
                "-i",
            ])
            .arg(file),
        Duration::from_secs(30),
        None,
    )?;
    if !output.status.success() {
        return Err(format!(
            "Could not inspect {}. Check the format and file location.",
            file.display()
        ));
    }
    let data: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    let has = |k: &str| {
        data["streams"]
            .as_array()
            .is_some_and(|s| s.iter().any(|v| v["codec_type"] == k))
    };
    let duration = data["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or_default();
    if !has(kind) || !(0.04..=86_400.).contains(&duration) {
        return Err(format!("No usable {kind} track in {}", file.display()));
    }
    Ok(Media {
        file: file.to_owned(),
        duration,
        audio: has("audio"),
    })
}

#[tauri::command]
pub(crate) async fn movie_probe(path: String, kind: String) -> Result<f64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect(&Job::default(), &path, &kind).map(|m| m.duration)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn render(
    p: Project,
    dest: Option<String>,
    job: &Job,
    progress: &dyn Fn(u8),
) -> Result<String, String> {
    let op = job.operation()?;
    progress(0);
    let even = |n: u32| (32..=4096).contains(&n) && n.is_multiple_of(2);
    if !even(p.width)
        || !even(p.height)
        || !matches!(p.fps, 24 | 25 | 30 | 60)
        || p.clips.len() > 24
        || !p.clips.iter().any(|c| c.kind == "video")
    {
        return Err("Add video and choose a supported frame size and rate.".into());
    }
    let stage = if let Some(ref path) = dest {
        let path = Path::new(path);
        if !path.is_absolute()
            || path.exists()
            || !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
        {
            return Err("Choose a new MP4 filename. Existing movies are kept intact.".into());
        }
        super::ExportStage::new(path.parent().ok_or("Choose a movie folder")?, "mp4")?
    } else {
        super::ExportStage::create(&std::env::temp_dir(), "mp4")?
    };
    let file = &stage.path;
    let ratio = if dest.is_some() {
        1.0
    } else {
        (720. / p.width.max(p.height) as f64).min(1.)
    };
    let dim = |n: u32| ((n as f64 * ratio / 2.).round() as u32).max(1) * 2;
    let (w, h, fps) = (dim(p.width), dim(p.height), p.fps);
    let mut ff = binary("ffmpeg")?;
    ff.args([
        "-v",
        "error",
        "-nostdin",
        "-n",
        "-filter_complex_threads",
        "1",
    ]);
    let mut filters = Vec::new();
    let mut tracks = String::new();
    let mut total = 0.0;
    let mut previous: f64 = 0.;
    let mut n = 0;
    let mut music = 0;
    for (i, c) in p.clips.iter().enumerate() {
        let media = inspect(job, &c.path, &c.kind)?;
        let len = c.end - c.start;
        if !(0.039..=600.).contains(&len)
            || !(0.0..=media.duration).contains(&c.start)
            || c.end > media.duration + 0.001
            || !(0.0..=2.0).contains(&c.volume)
            || !(0.0..=3.0).contains(&c.fade)
            || !(0.0..=600.).contains(&c.offset)
        {
            return Err("Check clip range, volume, offset and fade.".into());
        }
        ff.args([
            "-protocol_whitelist",
            "file,pipe",
            "-format_whitelist",
            "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,wav,flac,ogg,mp3,aiff,aac",
            "-threads",
            "2",
            "-ss",
            &c.start.to_string(),
            "-t",
            &len.to_string(),
            "-i",
        ])
        .arg(&media.file);
        let audio = if media.audio {
            format!("[{i}:a:0]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume={},apad",c.volume)
        } else {
            "anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp".into()
        };
        let audio = format!("{audio},atrim=duration={len},asetpts=PTS-STARTPTS");
        let fade = c.fade.min(len / 2.);
        if c.kind == "audio" {
            let ramp = if fade > 0. {
                format!(
                    ",afade=t=in:d={fade},afade=t=out:st={}:d={fade}",
                    len - fade
                )
            } else {
                String::new()
            };
            filters.push(format!(
                "{audio}{ramp},adelay={}:all=1[m{i}]",
                (c.offset * 1000.).round() as u64
            ));
            tracks.push_str(&format!("[m{i}]"));
            music += 1;
            continue;
        }
        filters.push(format!("[{i}:v:0]setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},format=yuv420p,settb=AVTB,tpad=stop_mode=clone:stop_duration={len},trim=duration={len}[v{i}]"));
        filters.push(format!("{audio}[a{i}]"));
        let overlap = fade.min(previous / 2.);
        let next = n + 1;
        if n == 0 {
            filters.push(format!("[v{i}]null[V1]"));
            filters.push(format!("[a{i}]anull[A1]"));
        } else {
            let (v, a) = if overlap > 0. {
                (
                    format!(
                        "xfade=transition=fade:duration={overlap}:offset={}",
                        total - overlap
                    ),
                    format!("acrossfade=d={overlap}"),
                )
            } else {
                ("concat=n=2:v=1:a=0".into(), "concat=n=2:v=0:a=1".into())
            };
            filters.push(format!("[V{n}][v{i}]{v},fps={fps},settb=AVTB[V{next}]"));
            filters.push(format!("[A{n}][a{i}]{a}[A{next}]"));
        }
        total += len - overlap;
        n = next;
        previous = len;
    }
    if total > 600.00001 {
        return Err("Trim the video to ten minutes or less.".into());
    }
    filters.push(if music>0 {format!("[A{n}]{tracks}amix=inputs={}:duration=first:normalize=0,alimiter=limit=0.98:level=0[out]",music+1)}else{format!("[A{n}]anull[out]")});
    let limit = if dest.is_some() {
        total
    } else {
        total.min(30.)
    };
    let result = job.run(
        ff.args([
            "-nostats",
            "-progress",
            "pipe:1",
            "-filter_complex",
            &filters.join(";"),
            "-map",
            &format!("[V{n}]"),
            "-map",
            "[out]",
            "-t",
            &limit.to_string(),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-threads",
            "2",
            "-crf",
            if dest.is_some() { "18" } else { "27" },
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
        ])
        .arg(file),
        Duration::from_secs(if dest.is_some() { 3600 } else { 180 }),
        Some((limit, progress)),
    )?;
    if !result.status.success() {
        return Err(format!(
            "Video render failed. {}",
            String::from_utf8_lossy(&result.stderr)
                .chars()
                .take(600)
                .collect::<String>()
        ));
    }
    if let Some(path) = dest {
        if !op.publish_new(&stage, Path::new(&path))? {
            return Err("Another file appeared at the destination. Choose a new MP4 name.".into());
        }
        progress(100);
        Ok(path)
    } else {
        if file.metadata().map_err(|e| e.to_string())?.len() > 16 * 1024 * 1024 {
            return Err(
                "This preview exceeds 16 MB. Shorten the clips or export the movie.".into(),
            );
        }
        let preview = super::vision::encode_base64(
            &std::fs::read(stage.verified_path()?).map_err(|e| e.to_string())?,
        );
        op.check_active()?;
        progress(100);
        Ok(format!("data:video/mp4;base64,{preview}"))
    }
}

#[tauri::command]
pub(crate) async fn movie_render(
    project: Project,
    dest_path: Option<String>,
    job_id: String,
    progress: tauri::ipc::Channel<u8>,
) -> Result<String, String> {
    let reg = Registration::start(job_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = render(project, dest_path, &reg.0, &|pct| {
            let _ = progress.send(pct);
        });
        drop(reg);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn movie_cancel(job_id: String) {
    super::movie_process::cancel(Some(&job_id));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires FFmpeg and ffprobe with libx264"]
    fn movie_trim_dissolve_mix_and_protect_existing() {
        binary("ffmpeg")
            .expect("FFmpeg integration test requires ffmpeg; install FFmpeg on this Mac first");
        binary("ffprobe")
            .expect("FFmpeg integration test requires ffprobe; install FFmpeg on this Mac first");
        let dir = tempfile::tempdir().unwrap();
        let mut clips = vec![];
        for (i, src) in [
            "color=blue:s=64x48:r=24",
            "color=red:s=48x64:r=30",
            "anullsrc=r=48000:cl=stereo",
        ]
        .iter()
        .enumerate()
        {
            let path = dir.path().join(if i == 2 {
                "silence.wav".into()
            } else {
                format!("{i}.mp4")
            });
            assert!(binary("ffmpeg")
                .unwrap()
                .args(["-v", "error", "-f", "lavfi", "-i", src, "-t", "2"])
                .arg(&path)
                .status()
                .unwrap()
                .success());
            clips.push(serde_json::json!({"kind":if i==2{"audio"}else{"video"},"path":path,"start":0.25,"end":1.75,"volume":0.75,"offset":0.25,"fade":0.5}));
        }
        clips.push(serde_json::json!({"kind":"video","path":dir.path().join("0.mp4"),"start":0.25,"end":0.75,"volume":1,"offset":0,"fade":0}));
        let project = || {
            serde_json::from_value(
                serde_json::json!({"width":80,"height":64,"fps":24,"clips":clips}),
            )
            .unwrap()
        };
        let path = dir.path().join("out.mp4").to_string_lossy().into_owned();
        let job = Job::default();
        let updates = std::cell::RefCell::new(Vec::new());
        render(project(), Some(path.clone()), &job, &|v| {
            updates.borrow_mut().push(v)
        })
        .unwrap();
        let updates = updates.into_inner();
        assert_eq!(updates.first(), Some(&0));
        assert!(updates.iter().any(|pct| (1..100).contains(pct)));
        assert_eq!(updates.last(), Some(&100));
        let output = inspect(&job, &path, "video").unwrap();
        assert!(
            output.audio && (output.duration - 3.).abs() < 0.1,
            "duration {}",
            output.duration
        );
        assert!(render(project(), Some(path), &job, &|_| {}).is_err());
        assert!(render(project(), None, &job, &|_| {})
            .unwrap()
            .starts_with("data:video/mp4;base64,"));
    }
}
