use std::collections::HashMap;

use git_koi::pond::PondSize;
use koi_grain::{
    BODIES, BakeRequest, SWIM_POND, SwimGrid, bake, bake_swim, build_palette, load_development,
    shelf_pack, swim_meta_json,
};

fn snapshot() -> Vec<u8> {
    std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/web/snapshot.json"))
        .expect("web/snapshot.json is in the repository")
}

#[test]
fn shelf_pack_places_boxes_without_overlap() {
    let sizes = [(10, 4), (3, 9), (7, 7), (5, 2), (12, 3), (1, 1)];
    let ((width, height), corners) = shelf_pack(&sizes);
    let mut used = vec![false; (width * height) as usize];
    for (&(w, h), &(x, y)) in sizes.iter().zip(&corners) {
        assert!(x + w <= width && y + h <= height, "box is inside the sheet");
        for row in y..y + h {
            for column in x..x + w {
                let cell = &mut used[(row * width + column) as usize];
                assert!(!*cell, "boxes do not overlap");
                *cell = true;
            }
        }
    }
}

#[test]
fn palette_is_exact_when_the_colors_fit() {
    let counts = HashMap::from([([1, 2, 3, 255], 5), ([9, 9, 9, 128], 1), ([0, 0, 0, 0], 50)]);
    let palette = build_palette(counts, 15);
    assert_eq!(palette, vec![[0, 0, 0, 0], [1, 2, 3, 255], [9, 9, 9, 128]]);
}

#[test]
fn palette_keeps_the_limit() {
    let counts: HashMap<[u8; 4], u32> = (0..200u32)
        .map(|value| ([value as u8, (value * 3) as u8, 7, 255], value + 1))
        .collect();
    let palette = build_palette(counts, 15);
    assert_eq!(
        palette.len(),
        16,
        "15 opaque colors and one transparent entry"
    );
    assert_eq!(palette[0], [0, 0, 0, 0]);
}

#[test]
fn bake_packs_every_frame_of_the_day_loop() {
    let development = load_development(&snapshot()).expect("snapshot is valid");
    let sheet = bake(&BakeRequest {
        development: &development,
        body: BODIES[0].1,
        behavior: None,
        pond_size: PondSize::default(),
        still: false,
        max_colors: 15,
    });
    assert!(
        sheet.placements.len() >= 90,
        "a loop has at least 90 frames"
    );
    assert!(sheet.palette.len() <= 16);
    for placement in &sheet.placements {
        assert!(placement.sheet_x + placement.width <= sheet.width);
        assert!(placement.sheet_y + placement.height <= sheet.height);
        assert!(placement.pond_x + placement.width <= sheet.pond_width);
        assert!(placement.pond_y + placement.height <= sheet.pond_height);
    }
    let opaque = sheet.indices.iter().filter(|&&index| index != 0).count();
    assert!(
        opaque > sheet.placements.len() * 500,
        "each frame has koi pixels"
    );
    let png = sheet.encode_png().expect("sheet encodes");
    assert_eq!(&png[1..4], b"PNG");
    let meta = sheet.meta_json("white");
    assert_eq!(
        meta["rects"].as_array().map(Vec::len),
        Some(sheet.placements.len() * 6)
    );
}

#[test]
fn bake_is_deterministic() {
    let development = load_development(&snapshot()).expect("snapshot is valid");
    let request = BakeRequest {
        development: &development,
        body: BODIES[4].1,
        behavior: None,
        pond_size: PondSize::default(),
        still: true,
        max_colors: 15,
    };
    assert_eq!(bake(&request).indices, bake(&request).indices);
}

fn small_grid() -> SwimGrid {
    SwimGrid {
        phases: 2,
        strokes: vec![0.0, 1.0],
        bends: vec![-1.0, 0.0, 1.0],
    }
}

#[test]
fn swim_grid_orders_frames_with_the_phase_fastest() {
    let grid = SwimGrid::default();
    // The page bends the body itself, so the default grid has one straight bend.
    assert_eq!(grid.frame_count(), 24 * 4);
    assert_eq!(grid.bends, vec![0.0]);
    assert_eq!(grid.frame_index(0, 0, 0), 0);
    assert_eq!(grid.frame_index(1, 0, 0), 1);
    assert_eq!(grid.frame_index(0, 1, 0), 24);
    assert_eq!(grid.frame_index(23, 3, 0), grid.frame_count() - 1);
    let three_bends = SwimGrid {
        phases: 12,
        strokes: vec![0.0, 1.0],
        bends: vec![-1.0, 0.0, 1.0],
    };
    assert_eq!(three_bends.frame_index(0, 0, 1), 24);
    assert_eq!(
        three_bends.frame_index(11, 1, 2),
        three_bends.frame_count() - 1
    );
}

#[test]
fn swim_frames_put_the_head_at_the_pond_center_facing_right() {
    let development = load_development(&snapshot()).expect("snapshot loads");
    let grid = small_grid();
    let sheet = bake_swim(&development, BODIES[0].1, &grid, 15);
    assert_eq!(sheet.placements.len(), grid.frame_count());
    let (head_x, head_y) = (SWIM_POND.0 / 2, SWIM_POND.1 / 2);
    let straight = sheet.placements[grid.frame_index(0, 0, 1)];
    // The body lies to the left of the head, and only the snout and whiskers reach
    // a few pixels past it.
    assert!(straight.pond_x < head_x - 60, "the body trails to the left");
    let right_edge = straight.pond_x + straight.width;
    assert!(
        right_edge >= head_x && right_edge <= head_x + 24,
        "the head is at the center: right edge {right_edge}"
    );
    assert!(straight.pond_y < head_y && straight.pond_y + straight.height > head_y);
    // A positive bend curves the tail up on the screen, a negative bend down.
    let up = sheet.placements[grid.frame_index(0, 0, 2)];
    let down = sheet.placements[grid.frame_index(0, 0, 0)];
    assert!(
        up.pond_y + 10 < straight.pond_y,
        "positive bend: the tail goes up"
    );
    assert!(
        down.pond_y + down.height > straight.pond_y + straight.height + 10,
        "negative bend: the tail goes down"
    );
    // A stroke frame is not the same picture as a glide frame.
    let glide = sheet.placements[grid.frame_index(0, 0, 1)];
    let stroke = sheet.placements[grid.frame_index(0, 1, 1)];
    let crop = |p: koi_grain::Placement| -> Vec<u8> {
        (0..p.height)
            .flat_map(|y| {
                let start = ((p.sheet_y + y) * sheet.width + p.sheet_x) as usize;
                sheet.indices[start..start + p.width as usize].to_vec()
            })
            .collect()
    };
    assert!(
        (glide.width, glide.height) != (stroke.width, stroke.height) || crop(glide) != crop(stroke),
        "a stroke changes the pose"
    );
    // The two phases of a stroke are half a tail beat apart, so they differ.
    let half_beat = sheet.placements[grid.frame_index(1, 1, 1)];
    assert!(
        (stroke.width, stroke.height) != (half_beat.width, half_beat.height)
            || crop(stroke) != crop(half_beat),
        "the tail phase changes the pose"
    );
}

#[test]
fn swim_metadata_names_the_grid_and_the_head() {
    let development = load_development(&snapshot()).expect("snapshot loads");
    let grid = small_grid();
    let sheet = bake_swim(&development, BODIES[0].1, &grid, 15);
    let meta = swim_meta_json(&sheet, &grid, "white");
    assert_eq!(meta["grid"]["phases"], 2);
    assert_eq!(meta["grid"]["bends"], serde_json::json!([-1.0, 0.0, 1.0]));
    assert_eq!(meta["head"], serde_json::json!([256, 256]));
    assert_eq!(
        meta["rects"].as_array().map(Vec::len),
        Some(6 * grid.frame_count())
    );
}

#[test]
fn free_swim_pose_follows_the_stroke_and_the_turn() {
    use git_koi::motion::calculate_free_swim_pose;
    let glide = calculate_free_swim_pose(0.3, 0.0, 0.0);
    let stroke = calculate_free_swim_pose(0.3, 1.0, 0.0);
    assert!(stroke.wave_strength > glide.wave_strength);
    // The stroke is clamped to 0..1.
    assert_eq!(calculate_free_swim_pose(0.3, 5.0, 0.0), stroke);
    assert_eq!(calculate_free_swim_pose(0.3, -5.0, 0.0), glide);
    // A turn opens one side fin and closes the other, and the two turns mirror.
    let left = calculate_free_swim_pose(0.3, 0.5, 1.0);
    let right = calculate_free_swim_pose(0.3, 0.5, -1.0);
    let [left_a, left_b] = left.side_fin_openings_radians;
    let [right_a, right_b] = right.side_fin_openings_radians;
    assert!(left_a != left_b);
    assert!((left_a - right_b).abs() < 1e-12 && (left_b - right_a).abs() < 1e-12);
}
