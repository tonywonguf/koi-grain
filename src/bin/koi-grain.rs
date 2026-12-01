//! The koi-grain command.
//!
//! `koi-grain collect LOGIN` prints a git-koi snapshot of a public account, with the
//! git-koi collector and an authenticated GitHub CLI (`gh`).
//! `koi-grain bake SNAPSHOT --out DIR [--body B,...] [--colors N]`
//! writes a free-swim sprite grid and its metadata for each body into DIR.
//! `koi-grain bench SNAPSHOT` prints how long one frame takes to draw.

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use chrono::Utc;
use git_koi::collect::{GhCli, collect_account_snapshot};
use git_koi::pond::PondSize;
use git_koi::render::SwimLoop;
use koi_grain::{
    BEHAVIORS, BODIES, SwimGrid, bake_swim, behavior_name, load_development, swim_meta_json,
};

const USAGE: &str = "Usage: koi-grain collect LOGIN
       koi-grain bake SNAPSHOT --out DIR [--body white,gold,...|all] [--colors N]
       koi-grain bench SNAPSHOT";

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let result = match words.as_slice() {
        ["collect", login] => collect(login),
        ["bake", snapshot_path, options @ ..] => run_bake(snapshot_path, options),
        ["bench", snapshot_path] => bench(snapshot_path),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("koi-grain: {error}");
            ExitCode::FAILURE
        }
    }
}

fn collect(login: &str) -> Result<(), String> {
    let snapshot = collect_account_snapshot(&GhCli, login, Utc::now().date_naive())
        .map_err(|error| error.to_string())?;
    println!(
        "{}",
        serde_json::to_string(&snapshot).map_err(|error| error.to_string())?
    );
    Ok(())
}

fn run_bake(snapshot_path: &str, options: &[&str]) -> Result<(), String> {
    let mut out_dir = None;
    let mut body_names = vec!["white"];
    let mut max_colors = 15;
    let mut rest = options.iter();
    while let Some(option) = rest.next() {
        let value = rest
            .next()
            .ok_or(format!("{option} needs a value\n{USAGE}"))?;
        match *option {
            "--out" => out_dir = Some(Path::new(value)),
            "--body" if *value == "all" => {
                body_names = BODIES.iter().map(|(name, _)| *name).collect()
            }
            "--body" => body_names = value.split(',').collect(),
            "--colors" => {
                max_colors = value.parse().map_err(|_| format!("bad --colors {value}"))?
            }
            _ => return Err(format!("unknown option {option}\n{USAGE}")),
        }
    }
    let out_dir = out_dir.ok_or(format!("--out is required\n{USAGE}"))?;
    let snapshot_json = std::fs::read(snapshot_path).map_err(|error| error.to_string())?;
    let development = load_development(&snapshot_json)?;
    std::fs::create_dir_all(out_dir).map_err(|error| error.to_string())?;
    let mut bodies_meta = serde_json::Map::new();
    for body_name in body_names {
        let body = BODIES
            .iter()
            .find(|(name, _)| *name == body_name)
            .map(|(_, body)| *body)
            .ok_or(format!("unknown body {body_name}"))?;
        let mut entry = serde_json::Map::new();
        let grid = SwimGrid::default();
        let sheet = bake_swim(&development, body, &grid, max_colors);
        let file_name = format!("{body_name}-swim.png");
        let png = sheet.encode_png().map_err(|error| error.to_string())?;
        std::fs::write(out_dir.join(&file_name), &png).map_err(|error| error.to_string())?;
        // The frame rectangles go in a file per body, so a page loads only its body.
        let meta_name = format!("{body_name}-swim.json");
        let mut meta = swim_meta_json(&sheet, &grid, body_name);
        meta["colors"] = (sheet.palette.len() - 1).into();
        std::fs::write(
            out_dir.join(&meta_name),
            serde_json::to_string(&meta).map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        eprintln!(
            "{file_name}: {} frames, sheet {}x{}, {} bytes",
            sheet.placements.len(),
            sheet.width,
            sheet.height,
            png.len()
        );
        entry.insert(
            "swim".into(),
            serde_json::json!({ "src": file_name, "meta": meta_name, "bytes": png.len() }),
        );
        bodies_meta.insert(body_name.into(), entry.into());
    }
    let manifest = serde_json::json!({
        "generator": "koi-grain, drawn by git-koi (MIT, Anthony Yalong)",
        "info": koi_grain::describe(&development),
        "bodies": bodies_meta,
    });
    std::fs::write(
        out_dir.join("koi.json"),
        serde_json::to_string(&manifest).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())
}

fn bench(snapshot_path: &str) -> Result<(), String> {
    let snapshot_json = std::fs::read(snapshot_path).map_err(|error| error.to_string())?;
    let development = load_development(&snapshot_json)?;
    for (width, height) in [(256, 256), (768, 256)] {
        let pond_size = PondSize::new(width, height).map_err(|error| error.to_string())?;
        for (_, behavior) in BEHAVIORS {
            let swim_loop = SwimLoop::new(&development, BODIES[0].1, behavior, pond_size);
            let frame_count = swim_loop.frame_count();
            let start = Instant::now();
            for frame_index in 0..frame_count {
                std::hint::black_box(swim_loop.render_frame(frame_index));
            }
            let per_frame = start.elapsed().as_secs_f64() * 1000.0 / f64::from(frame_count);
            println!(
                "{width}x{height} {}: {frame_count} frames, {per_frame:.2} ms/frame",
                behavior_name(behavior)
            );
        }
    }
    Ok(())
}
