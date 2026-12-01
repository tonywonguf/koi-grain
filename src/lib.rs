//! Bake a git-koi swim loop into a sprite sheet for the koi-grain web renderer.
//!
//! git-koi (MIT, Anthony Yalong) derives the koi from a public account snapshot and
//! draws each frame of the day's loop. One frame takes about 45 to 65 ms to draw on a
//! laptop CPU. That is too slow for live drawing in a browser at 15 frames per second.
//! So this crate draws the loop once at build time and packs it:
//!
//! 1. Each frame is cropped to the box around its opaque pixels.
//! 2. The crops go into one sheet, in rows of crops sorted by height (shelf packing).
//! 3. The colors go into one palette of at most `max_colors` entries plus one
//!    transparent entry, so the sheet is a small indexed image. The web renderer
//!    quantizes to a few colors anyway.
//!
//! The page draws the crop of the current frame at its pond offset, then runs effects.

use std::collections::HashMap;

use git_koi::behavior::{Behavior, select_behavior};
use git_koi::coat::KoiBody;
use git_koi::history::AccountSnapshot;
use git_koi::koi::{KoiDevelopment, derive_koi_development};
use git_koi::motion::FRAMES_PER_SECOND;
use git_koi::motion::calculate_free_swim_pose;
use git_koi::pond::PondSize;
use git_koi::render::{KoiFrame, SwimLoop, render_free_pose, render_koi_in};

/// The six bodies, by their git-koi command-line names.
pub const BODIES: [(&str, KoiBody); 6] = [
    ("white", KoiBody::White),
    ("black", KoiBody::Black),
    ("asagi", KoiBody::Asagi),
    ("tea", KoiBody::Tea),
    ("gold", KoiBody::Gold),
    ("platinum", KoiBody::Platinum),
];

/// The five behaviors, by name.
pub const BEHAVIORS: [(&str, Behavior); 5] = [
    ("deep-rest", Behavior::DeepRest),
    ("rest", Behavior::Rest),
    ("surface-feeding", Behavior::SurfaceFeeding),
    ("dart", Behavior::Dart),
    ("cruise", Behavior::Cruise),
];

/// The name of a behavior.
pub fn behavior_name(behavior: Behavior) -> &'static str {
    BEHAVIORS
        .iter()
        .find(|(_, candidate)| *candidate == behavior)
        .map_or("cruise", |(name, _)| name)
}

/// Parse a snapshot and derive its koi.
pub fn load_development(snapshot_json: &[u8]) -> Result<KoiDevelopment, String> {
    let snapshot: AccountSnapshot =
        serde_json::from_slice(snapshot_json).map_err(|error| error.to_string())?;
    derive_koi_development(&snapshot).map_err(|error| error.to_string())
}

/// What to bake.
pub struct BakeRequest<'a> {
    /// The koi.
    pub development: &'a KoiDevelopment,
    /// The body to draw.
    pub body: KoiBody,
    /// `None` uses the day's behavior, as git-koi chooses it.
    pub behavior: Option<Behavior>,
    /// The pond, at least 256 on each side.
    pub pond_size: PondSize,
    /// `true` draws one centered pose (for reduced motion) instead of a loop.
    pub still: bool,
    /// The most opaque colors the palette keeps, 1 to 255.
    pub max_colors: usize,
}

/// Where one frame's crop is in the sheet and in the pond.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Placement {
    /// The crop's left edge in the sheet.
    pub sheet_x: u32,
    /// The crop's top edge in the sheet.
    pub sheet_y: u32,
    /// The crop width.
    pub width: u32,
    /// The crop height.
    pub height: u32,
    /// The crop's left edge in the pond.
    pub pond_x: u32,
    /// The crop's top edge in the pond.
    pub pond_y: u32,
}

/// A packed loop: one indexed image and the facts the page needs to draw it.
pub struct SpriteSheet {
    /// The sheet width in pixels.
    pub width: u32,
    /// The sheet height in pixels.
    pub height: u32,
    /// One palette index per pixel, row by row. Index 0 is transparent.
    pub indices: Vec<u8>,
    /// RGBA for each palette index.
    pub palette: Vec<[u8; 4]>,
    /// One placement per frame, in frame order.
    pub placements: Vec<Placement>,
    /// The pond width in native pixels.
    pub pond_width: u32,
    /// The pond height in native pixels.
    pub pond_height: u32,
    /// The behavior that was drawn.
    pub behavior: Behavior,
}

impl SpriteSheet {
    /// The metadata as JSON, for the page. `rects` holds six numbers per frame:
    /// sheet x, sheet y, width, height, pond x, pond y.
    pub fn meta_json(&self, body_name: &str) -> serde_json::Value {
        serde_json::json!({
            "body": body_name,
            "behavior": behavior_name(self.behavior),
            "fps": FRAMES_PER_SECOND,
            "frames": self.placements.len(),
            "pond": [self.pond_width, self.pond_height],
            "sheet": [self.width, self.height],
            "rects": self
                .placements
                .iter()
                .flat_map(|p| [p.sheet_x, p.sheet_y, p.width, p.height, p.pond_x, p.pond_y])
                .collect::<Vec<_>>(),
        })
    }

    /// Encode the sheet as an indexed PNG with a transparency chunk. A palette of 16
    /// entries or fewer is written with 4 bits per pixel.
    pub fn encode_png(&self) -> Result<Vec<u8>, png::EncodingError> {
        let four_bit = self.palette.len() <= 16;
        let data: Vec<u8> = if four_bit {
            self.indices
                .chunks(self.width as usize)
                .flat_map(|row| {
                    row.chunks(2)
                        .map(|pair| (pair[0] << 4) | pair.get(1).copied().unwrap_or(0))
                        .collect::<Vec<u8>>()
                })
                .collect()
        } else {
            self.indices.clone()
        };
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, self.width, self.height);
            encoder.set_color(png::ColorType::Indexed);
            encoder.set_depth(if four_bit {
                png::BitDepth::Four
            } else {
                png::BitDepth::Eight
            });
            encoder.set_compression(png::Compression::High);
            encoder.set_palette(
                self.palette
                    .iter()
                    .flat_map(|c| [c[0], c[1], c[2]])
                    .collect::<Vec<_>>(),
            );
            encoder.set_trns(self.palette.iter().map(|c| c[3]).collect::<Vec<_>>());
            let mut writer = encoder.write_header()?;
            writer.write_image_data(&data)?;
        }
        Ok(bytes)
    }
}

/// Draw every frame of the request and pack the frames into a sprite sheet.
pub fn bake(request: &BakeRequest) -> SpriteSheet {
    let behavior = request
        .behavior
        .unwrap_or_else(|| select_behavior(request.development));
    let frames: Vec<KoiFrame> = if request.still {
        vec![render_koi_in(
            request.pond_size,
            request.development,
            request.body,
        )]
    } else {
        let swim_loop = SwimLoop::new(
            request.development,
            request.body,
            behavior,
            request.pond_size,
        );
        (0..swim_loop.frame_count())
            .map(|frame_index| swim_loop.render_frame(frame_index))
            .collect()
    };
    pack(&frames, request.pond_size, behavior, request.max_colors)
}

/// The box around the pixels with alpha above zero, as (x, y, width, height).
pub fn opaque_box(rgba: &[u8], width: u32, height: u32) -> (u32, u32, u32, u32) {
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (width, height, 0, 0);
    for y in 0..height {
        for x in 0..width {
            if rgba[((y * width + x) * 4 + 3) as usize] > 0 {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if min_x > max_x {
        (0, 0, 1, 1)
    } else {
        (min_x, min_y, max_x - min_x + 1, max_y - min_y + 1)
    }
}

/// Place boxes of the given sizes in shelves (rows) of a sheet about as wide as it is
/// tall. Returns the sheet size and each box's top-left corner, in input order.
pub fn shelf_pack(sizes: &[(u32, u32)]) -> ((u32, u32), Vec<(u32, u32)>) {
    let area: u64 = sizes
        .iter()
        .map(|&(w, h)| u64::from(w) * u64::from(h))
        .sum();
    let widest = sizes.iter().map(|s| s.0).max().unwrap_or(1);
    let sheet_width = ((area as f64).sqrt() * 1.05).ceil().max(f64::from(widest)) as u32;
    let mut order: Vec<usize> = (0..sizes.len()).collect();
    order.sort_by_key(|&index| std::cmp::Reverse(sizes[index].1));
    let mut corners = vec![(0, 0); sizes.len()];
    let (mut x, mut y, mut shelf_height) = (0u32, 0u32, 0u32);
    for index in order {
        let (w, h) = sizes[index];
        if x + w > sheet_width {
            x = 0;
            y += shelf_height;
            shelf_height = 0;
        }
        corners[index] = (x, y);
        x += w;
        shelf_height = shelf_height.max(h);
    }
    ((sheet_width, y + shelf_height), corners)
}

fn pack(
    frames: &[KoiFrame],
    pond_size: PondSize,
    behavior: Behavior,
    max_colors: usize,
) -> SpriteSheet {
    let pond_width = pond_size.width_pixels();
    let pond_height = pond_size.height_pixels();
    let boxes: Vec<_> = frames
        .iter()
        .map(|frame| opaque_box(frame.as_rgba_bytes(), pond_width, pond_height))
        .collect();
    let sizes: Vec<(u32, u32)> = boxes.iter().map(|b| (b.2, b.3)).collect();
    let ((width, height), corners) = shelf_pack(&sizes);

    let mut counts: HashMap<[u8; 4], u32> = HashMap::new();
    let mut rgba_sheet = vec![[0u8; 4]; (width * height) as usize];
    let mut placements = Vec::with_capacity(frames.len());
    for ((frame, &(box_x, box_y, box_w, box_h)), &(sheet_x, sheet_y)) in
        frames.iter().zip(&boxes).zip(&corners)
    {
        placements.push(Placement {
            sheet_x,
            sheet_y,
            width: box_w,
            height: box_h,
            pond_x: box_x,
            pond_y: box_y,
        });
        let rgba = frame.as_rgba_bytes();
        for y in 0..box_h {
            for x in 0..box_w {
                let source = (((box_y + y) * pond_width + box_x + x) * 4) as usize;
                let pixel: [u8; 4] = rgba[source..source + 4].try_into().unwrap_or([0; 4]);
                if pixel[3] > 0 {
                    rgba_sheet[((sheet_y + y) * width + sheet_x + x) as usize] = pixel;
                    *counts.entry(pixel).or_insert(0) += 1;
                }
            }
        }
    }
    let palette = build_palette(counts, max_colors.clamp(1, 255));
    let mut lookup: HashMap<[u8; 4], u8> = HashMap::new();
    let indices = rgba_sheet
        .iter()
        .map(|pixel| {
            *lookup
                .entry(*pixel)
                .or_insert_with(|| nearest(&palette, *pixel))
        })
        .collect();
    SpriteSheet {
        width,
        height,
        indices,
        palette,
        placements,
        pond_width,
        pond_height,
        behavior,
    }
}

/// A palette with index 0 transparent and at most `max_colors` opaque entries, from
/// pixel counts per color. When the image has `max_colors` colors or fewer, the
/// palette is exact. Otherwise a median cut picks them, weighted by pixel count.
pub fn build_palette(counts: HashMap<[u8; 4], u32>, max_colors: usize) -> Vec<[u8; 4]> {
    let mut unique: Vec<([u8; 4], u32)> = counts.into_iter().filter(|e| e.0[3] > 0).collect();
    unique.sort_unstable();
    let mut palette = vec![[0u8; 4]];
    if unique.len() <= max_colors {
        palette.extend(unique.into_iter().map(|(color, _)| color));
        return palette;
    }
    let mut boxes = vec![unique];
    while boxes.len() < max_colors {
        // Split the box with the widest channel range, weighted by its pixel count.
        let Some((box_index, channel)) = boxes
            .iter()
            .enumerate()
            .filter(|(_, b)| b.len() > 1)
            .map(|(index, b)| {
                let (channel, range) = (0..4)
                    .map(|c| {
                        let low = b.iter().map(|e| e.0[c]).min().unwrap_or(0);
                        let high = b.iter().map(|e| e.0[c]).max().unwrap_or(0);
                        (c, u64::from(high - low))
                    })
                    .max_by_key(|&(_, range)| range)
                    .unwrap_or((0, 0));
                let weight: u64 = b.iter().map(|e| u64::from(e.1)).sum();
                (index, channel, range * u64::from(weight.max(2).ilog2()))
            })
            .max_by_key(|&(_, _, score)| score)
            .map(|(index, channel, _)| (index, channel))
        else {
            break;
        };
        let mut chosen = boxes.swap_remove(box_index);
        chosen.sort_unstable_by_key(|e| e.0[channel]);
        let total: u64 = chosen.iter().map(|e| u64::from(e.1)).sum();
        let mut running = 0u64;
        let split = chosen
            .iter()
            .position(|e| {
                running += u64::from(e.1);
                running * 2 >= total
            })
            .unwrap_or(0)
            .clamp(1, chosen.len() - 1);
        let upper = chosen.split_off(split);
        boxes.push(chosen);
        boxes.push(upper);
    }
    palette.extend(boxes.iter().map(|b| {
        let total: u64 = b.iter().map(|e| u64::from(e.1)).sum::<u64>().max(1);
        let mut mean = [0u8; 4];
        for (c, value) in mean.iter_mut().enumerate() {
            let sum: u64 = b.iter().map(|e| u64::from(e.0[c]) * u64::from(e.1)).sum();
            *value = (sum / total) as u8;
        }
        mean[3] = mean[3].max(1);
        mean
    }));
    palette
}

fn nearest(palette: &[[u8; 4]], pixel: [u8; 4]) -> u8 {
    if pixel[3] == 0 {
        return 0;
    }
    palette
        .iter()
        .enumerate()
        .skip(1)
        .min_by_key(|(_, entry)| {
            (0..4)
                .map(|c| {
                    let delta = i32::from(entry[c]) - i32::from(pixel[c]);
                    delta * delta
                })
                .sum::<i32>()
        })
        .map_or(0, |(index, _)| index as u8)
}

/// The facts about the koi that the page shows in its caption.
pub fn describe(development: &KoiDevelopment) -> serde_json::Value {
    let mut languages: Vec<(&String, &f64)> = development.language_shares.iter().collect();
    languages.sort_by(|left, right| right.1.total_cmp(left.1));
    let languages: Vec<serde_json::Value> = languages
        .into_iter()
        .take(4)
        .map(|(name, share)| {
            serde_json::json!({ "name": name, "share": (share * 100.0).round() / 100.0 })
        })
        .collect();
    serde_json::json!({
        "observed_on": development.observed_on.to_string(),
        "total_contributions": development.total_contributions,
        "behavior": behavior_name(select_behavior(development)),
        "quiet_days": development.recent_activity.quiet_day_count,
        "longest_streak_weeks": development.streaks.longest.len(),
        "languages": languages,
    })
}

/// The sprite grid for free swimming. The page moves and turns the koi along its own
/// path and picks the frame for the tail beat, the stroke and the body bend.
pub struct SwimGrid {
    /// Tail-beat phases in one beat, evenly spaced.
    pub phases: usize,
    /// Stroke strengths, 0 (glide) through 1 (full stroke).
    pub strokes: Vec<f64>,
    /// Total body bends in radians, head to tail. Positive curves the tail up on the
    /// screen, as when the koi turns toward the top of the screen.
    pub bends: Vec<f64>,
}

impl Default for SwimGrid {
    fn default() -> Self {
        SwimGrid {
            // The page bends the body in the shader and mixes the two nearest
            // stroke levels, so one straight bend and four strokes are enough.
            phases: 24,
            strokes: vec![0.15, 0.43, 0.72, 1.0],
            bends: vec![0.0],
        }
    }
}

impl SwimGrid {
    /// The frame index of a phase, stroke and bend index. Phase changes fastest.
    pub fn frame_index(&self, phase: usize, stroke: usize, bend: usize) -> usize {
        (bend * self.strokes.len() + stroke) * self.phases + phase
    }

    /// The number of frames in the grid.
    pub fn frame_count(&self) -> usize {
        self.phases * self.strokes.len() * self.bends.len()
    }
}

/// The pond for swim frames. The head is at its center, so the crop offsets in the
/// metadata minus half the pond give each crop's position relative to the head.
pub const SWIM_POND: (u32, u32) = (512, 512);

/// Draw every frame of a swim grid and pack the frames into a sprite sheet.
pub fn bake_swim(
    development: &KoiDevelopment,
    body: KoiBody,
    grid: &SwimGrid,
    max_colors: usize,
) -> SpriteSheet {
    let pond_size = PondSize::new(SWIM_POND.0, SWIM_POND.1).expect("the swim pond is valid");
    let widest_bend = grid
        .bends
        .iter()
        .fold(0.0f64, |widest, bend| widest.max(bend.abs()))
        .max(1e-9);
    let mut frames = Vec::with_capacity(grid.frame_count());
    for &bend in &grid.bends {
        for &stroke in &grid.strokes {
            for phase in 0..grid.phases {
                let wave_phase = std::f64::consts::TAU * phase as f64 / grid.phases as f64;
                let pose = calculate_free_swim_pose(wave_phase, stroke, bend / widest_bend);
                frames.push(render_free_pose(pond_size, development, body, &pose, bend));
            }
        }
    }
    pack(&frames, pond_size, select_behavior(development), max_colors)
}

/// The swim metadata as JSON: the sheet facts of `meta_json`, the grid, and the head
/// position in the swim pond.
pub fn swim_meta_json(sheet: &SpriteSheet, grid: &SwimGrid, body_name: &str) -> serde_json::Value {
    let mut meta = sheet.meta_json(body_name);
    meta["grid"] = serde_json::json!({
        "phases": grid.phases,
        "strokes": grid.strokes,
        "bends": grid.bends,
    });
    meta["head"] = serde_json::json!([SWIM_POND.0 / 2, SWIM_POND.1 / 2]);
    meta
}
