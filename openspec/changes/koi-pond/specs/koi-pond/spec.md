# Spec Delta

## Purpose

The koi pond is a small framed pond that a page mounts with one call, drawn in the palette and the dither of the page.

## ADDED Requirements

### Requirement: G1 Stone pond shape
The pond SHALL be a slightly oblong, irregular outline (not a circle or an ellipse) with a ring of coping stones of varied length and depth, mortar joints, a submerged wall and water that gets darker with depth. The same seed SHALL give the same pond.

#### Scenario: Shape is irregular and stable
- **WHEN** `pondShape(seed)` runs two times with the same seed
- **THEN** the outline and the stones are equal, the outline radius varies by more than a plain ellipse, and the stones have different lengths

### Requirement: G2 One dither and one palette
Every drawn pixel SHALL be one of the five palette tokens (surface, content, muted, accent, signal) or transparent, chosen with the 8x8 Bayer threshold. The palette SHALL come from the caller in light and dark mode.

#### Scenario: Only palette colors
- **WHEN** the pond draws with a given palette in light mode and in dark mode
- **THEN** each opaque pixel of the canvas equals one of the five token colors

### Requirement: G3 Parallax evaluated
The pond SHALL test a depth parallax (rim, water surface, koi, koi shadow) and SHALL keep it only if it does not cost clarity or speed. The docs SHALL give the decision and the reason.

#### Scenario: Parallax off with reduced motion
- **WHEN** the user prefers reduced motion
- **THEN** the pond draws one still frame with no parallax offset

### Requirement: G4 Smoother koi motion
The renderer SHALL advance the koi on a fixed time step and draw a state interpolated between steps, and SHALL blend the two nearest tail phases. The measurements before and after SHALL be in the docs.

#### Scenario: Same path at any frame rate
- **WHEN** the clock runs at 30, 60 and 144 frames per second for 20 s
- **THEN** the koi positions at the shared times agree within 0.5 pond px

### Requirement: G5 Speed and fallbacks
The module SHALL be under 30 KB gzip, start only when the page calls it, pause off screen and in a hidden tab, draw one still frame for reduced motion, and draw a still fallback without WebGL2. It SHALL work on a phone.

#### Scenario: Pause off screen
- **WHEN** the pond scrolls out of view
- **THEN** no new frames draw until it comes back
