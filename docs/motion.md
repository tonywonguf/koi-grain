# How the koi swims

The koi swims on a path that is smooth and random and that does not repeat. This note gives the research for each part of the motion model, the decisions, and the measurements. The code is in `web/koi-motion.js` (the path) and `web/koi-grain.js` (the frame choice and the shader).

## The problem with one fixed loop

git-koi draws one loop of 15 frames per second for each day. A loop repeats. On a homepage, the reader sees the same laps again after some seconds. Also, git-koi turns the whole koi in each frame, so the bake must store each heading as a separate frame.

koi-grain separates the two jobs:

1. The bake draws the body of the koi in place: the head at the center, facing right. It draws a grid of poses: 12 phases of the tail beat, 2 stroke levels (glide and full stroke) and 7 body bends from -1.2 to 1.2 radians. That is 168 frames, 108 to 132 KB as lossless WebP for each body.
2. The page moves the koi along a path that it calculates at each frame, and the shader turns the frame to the heading of the koi. The page picks the frame that has the nearest tail phase, stroke level and bend.

## The parts of the path model

All units are pond pixels, seconds and radians. The model advances in fixed steps of 1/60 s.

### 1. Turn rate: a random walk that returns to zero

Research on fish paths models a swimming fish as a "persistent turning walker": the speed is almost constant, and the turn rate follows an Ornstein-Uhlenbeck process (a random walk that a spring pulls back to zero). Gautrais and others fitted this model to the paths of real fish (Kuhlia mugil) in a tank. The same process on the velocity is the base of continuous-time correlated random walks in animal tracking (Johnson and others, 2008).

The koi uses this process for its turn rate. Each koi has its own memory time (2.2 to 4.2 s) and spread. A long memory gives long, gentle arcs. A short memory gives a nervous koi.

### 2. Meander: two slow sine waves

A random walk alone looks aimless. Two sine waves with unrelated frequencies (0.03 to 0.07 Hz and 0.09 to 0.16 Hz) add slow S-curves. The ratio of the two frequencies is random, so the sum does not repeat. Each koi also has a small favorite turn direction (handedness).

### 3. Steering: walls, food and curiosity

The steering follows the steering behaviors of Reynolds (1999). All steering changes the turn rate, never the position, so the path stays smooth.

- Walls: the koi looks ahead along the heading that it will have in half a second. When that point or the head comes near a wall, a turn grows smoothly from zero. At each new wall, the koi chooses a turn side, a lean and a reaction distance at random. Without the fixed side, a koi that swims straight at a wall cannot choose between left and right, and it crawls along the wall. Without the random lean and distance, all turns at the walls look the same. Near a wall, the koi also stops its stroke and slows down, as a real koi brakes before it turns.
- Food: a click drops food. The koi turns to it, swims with strokes, rises to the surface and eats it. Food in the outer band of the pond moves in a little, to where the koi can reach it.
- Curiosity: every 5 to 14 s, the koi takes an interest in a random place in the pond and drifts toward it with a weak pull. This breaks the laps along the walls that a fast koi otherwise falls into.

### 4. A second-order filter on the turn rate

The sum of the steering goes through a critically damped second-order filter. Thus the heading, the turn rate and the turn acceleration are continuous. The path has no corners and no sudden jerks.

### 5. Burst and coast

Koi do not swim at a constant speed. They make a few tail strokes and then glide. This "burst-and-coast" swimming saves energy (Weihs, 1974, and Videler and Weihs, 1982). For koi, Wu and others (2007) measured the kinematics of this mode and found an energy saving of about 45 percent.

The koi makes strokes of 0.3 to 1 s and glides of 1 to 8 s. The time depends on the behavior of the day and on the personality of the koi. The speed rises fast in a stroke and decays slowly in a glide. The tail beats at 0.7 Hz in a glide and at up to 2.8 Hz in a stroke.

### 6. A gentle current

A slow current moves the koi a little. The current is the curl of a sum of five sine waves (curl noise, Bridson and others, 2007). The curl of a field has no divergence, so the current does not collect the koi in one place.

### 7. Body bend, depth and shadow

- The body curves with the path: the bend comes from the curvature of the path (turn rate divided by speed) and from the turn rate. A koi that turns in place still curls. The bend changes slowly, so the body does not flicker between frames.
- The depth follows a slow random walk around the depth of the behavior: deep rest is deep, surface feeding is at the surface. A deeper koi is a little smaller, more tinted by the water, and its shadow is nearer and darker.
- A stroke near the surface leaves a small ring behind the tail.

### 8. U-turn at the pond edge

The wall steering alone can let a fast koi slide along a wall or stop in a corner. A U-turn prevents this. The U-turn starts in two cases:

1. The head is near the edge and points out of the pond. Near means half a body length plus 0.9 s of travel, but not more than 0.35 of the short side of the pond. Out means more than 1.9 rad away from the direction to the middle of the pond.
2. The head stays within 0.8 body lengths of a wall for 1 s and points more than 0.9 rad away from the middle.

During the U-turn, the koi turns at 2.2 to 2.8 rad/s toward the nearer side, and brakes. A koi that points straight out turns to a random side. The U-turn ends when the head points less than 0.9 rad away from the middle. The koi then makes a strong stroke into open water. The wall brake does not stop this stroke.

### 9. The hidden margin of the pond

The pond of the motion model reaches 0.45 body lengths past each side of the visible area. The koi can turn at the edge with part of its body out of sight. In the visible area, the koi never stops in a corner. The visible area is 2.0 body lengths on its short side, so the koi is large in the view.

In a pond of less than 3 body lengths, the bursts are shorter, in proportion to the size. A real koi in a small pond also swims slower.

### 10. Food

A click drops a piece of food. Each piece floats for 8 s. It fades in over 0.2 s, and blinks faster and faster in its last 2.5 s. The blink does not go below a quarter of full visibility. At most 3 pieces float at one time. A new piece removes the oldest piece. The koi swims to the nearest piece and eats it.

The nibble (pass 8). The koi eats with its mouth point (`mouthPoint`), 0.05 body lengths in front of the head. The koi turns its mouth to the pellet, and it turns harder when the pellet is near. When the pellet is in front of the mouth (within 70 degrees of the heading) and nearer than 0.45 body lengths, suction pulls the pellet to the mouth. A bite occurs only when the mouth point is within 0.1 body lengths of the pellet. Each bite opens the mouth for 0.05 s (2 to 3 frames), and the next bite can occur after 0.16 s. The pellet is 2 x 2 pond cells. After the first bite it is 1 cell. The second bite removes it. The pond draws a 1-cell notch in the head while the mouth is open, and a small ripple for each bite. In a simulation of 60 meals, 59 pellets were eaten (median 1.43 s).

## Smooth frames

The first renderer had three causes of jumps:

1. The renderer picked the nearest baked bend from 7 values. The bend of the koi changes all the time, so the pose changed suddenly 32 to 56 times in each minute.
2. The renderer picked the nearest of 2 stroke levels. The pose changed suddenly 17 to 33 times in each minute, and up to 12 of these changes reversed within 0.3 s.
3. The renderer drew at most 30 times per second with a time limit. On a 60 Hz screen, this drew after 1 or 2 refreshes by turns, so the motion juddered.

The fixes:

1. The bake makes straight poses only. The shader curves the body on a circular arc for each frame, so the bend changes continuously.
2. The bake makes 4 stroke levels. The shader mixes the two levels that are nearest to the stroke.
3. The renderer draws on each screen refresh. Above 90 Hz, it draws on each second refresh.
4. The shader samples each texel as a flat square with soft edges of one sample pitch. A slow turn then does not make the edges crawl.

A test with a fixed 1/60 s clock rendered 180 frames of each version and counted the changed pixels between neighbor frames:

| Version | Frames that changed | Largest change divided by the median change |
|---|---|---|
| Before | 89 of 179. The other frames repeated. | 2.4 |
| After | 179 of 179 | 1.7. The change rises and falls smoothly with the stroke. No frame is a spike above its neighbors. |

## Randomness and uniqueness

Two seeds control the koi:

1. The personality seed comes from the account facts and the day of the snapshot. It sets the memory time, the meander frequencies, the handedness, the vigor and the patience. The same koi on the same day has the same character.
2. The path seed is new on each visit. Each visit shows a new path.

The behavior of the day from git-koi sets the style: speed, stroke rate, glide time, wander, meander and depth for deep rest, rest, surface feeding, dart and cruise.

## Measurements

`node --test tests/` measures the model with 60 s and 90 s paths.

| Property | Requirement in the test | Result |
|---|---|---|
| The head stays in view | At least the hidden margin (0.45 body lengths) from each edge of the pond, 5 behaviors, 5 pond shapes, 4 seeds | Passed. In ponds of 2.9 body lengths, the closest approach was 0.46 body lengths. |
| Smooth motion | For each step of 1/60 s: heading change less than 0.06 rad, bend change less than 0.08 rad, no speed or position jumps | Passed. The largest heading step was 0.039 rad. |
| Long arcs | Mean turn rate 0.05 to 0.75 rad/s, 15 or fewer turn reversals in 60 s, in a wide pond. The limit allows the U-turns. | Passed. |
| No repeats | For 6 seeds of cruise, dart and surface feeding: the closest pair of 10 s stretches in 90 s is at least 0.1 body lengths apart on average, and the median is at least 0.2 | Passed. A strictly periodic path scores less than 0.05. |
| Food | The koi eats food across the pond within 20 s, also in deep rest. At most 3 pieces. Each piece goes away after 8 s. | Passed. |
| U-turn | The U-turn starts at the correct distance on each side of the pond, ends when the koi points back in, and takes less than 2.5 s. The head stays more than 0.3 body lengths from the edge. | Passed. |
| Wall time | In 90 s runs, the share of time near a wall and not turning away | 0.3 to 3.2 percent. The longest stretch was 2.7 s. Before the U-turn, it was 5.3 s. |

The first version of the model failed two of these tests. The turn rate changed direction 36 times in each minute, so the koi wiggled. A fast koi also fell into a lap along the walls. The predictive look-ahead, the fixed turn side at each wall, the random reaction distance and the curiosity target are the fixes.

## Sources

- Gautrais, J., Jost, C., Soria, M., and others (2009). Analyzing fish movement as a persistent turning walker. Journal of Mathematical Biology 58, 429-445. https://doi.org/10.1007/s00285-008-0198-7
- Johnson, D. S., London, J. M., Lea, M.-A., and Durban, J. W. (2008). Continuous-time correlated random walk model for animal telemetry data. Ecology 89(5), 1208-1215. https://doi.org/10.1890/07-1032.1
- Reynolds, C. W. (1999). Steering behaviors for autonomous characters. Game Developers Conference. https://www.red3d.com/cwr/papers/1999/gdc99steer.pdf
- Bridson, R., Hourihan, J., and Nordenstam, M. (2007). Curl-noise for procedural fluid flow. ACM Transactions on Graphics 26(3), 46. https://www.cs.ubc.ca/~rbridson/docs/bridson-siggraph2007-curlnoise.pdf
- Weihs, D. (1974). Energetic advantages of burst swimming of fish. Journal of Theoretical Biology 48(1), 215-229. https://doi.org/10.1016/0022-5193(74)90192-1
- Videler, J. J., and Weihs, D. (1982). Energetic advantages of burst-and-coast swimming of fish at high speeds. Journal of Experimental Biology 97, 169-178. https://doi.org/10.1242/jeb.97.1.169
- Wu, G., Yang, Y., and Zeng, L. (2007). Kinematics, hydrodynamics and energetic advantages of burst-and-coast swimming of koi carps (Cyprinus carpio koi). Journal of Experimental Biology 210, 2181-2191. https://doi.org/10.1242/jeb.001842

## Mutation tests

A mutation test changes one operator or one constant in the code and runs the tests. A good test suite fails on the change ("kills the mutant").

| Code | Tool | Result |
|---|---|---|
| `web/koi-motion.js` | A script that makes 377 mutants and tests a fixed sample of 160 | 106 killed (66 percent). The first run killed 84. Five new tests killed 22 more. |
| `src/lib.rs`, swim code | cargo-mutants | 19 of 23 killed (83 percent). |
| `web/koi-motion.js`, lines changed for the U-turn, food and small ponds | A script that mutates each changed line | 86 of 94 killed (91.5 percent). |
| `web/koi-grain.js`, the pose mix, food blink, sample pitch and random look | The same script | 88 of 90 killed (97.8 percent). |
| `web/koi-motion.js`, lines changed for the nibble (pass 8) | The same script | 92 of 112 killed (82.1 percent). The survivors are tuning values (mouth distance, reach, open time, turn gains), equal boundaries (`<` to `<=`), a cap that a step of 1/60 s never reaches, and the food of a stone pond, which the motion tests do not use. |

The JS survivors are of two types:

1. About 8 mutants do not change the behavior. For example, a sign change on a symmetric random range, or a position limit that the steering never reaches.
2. About 46 mutants double a tuning value, for example a style speed, a glide time, a meander frequency, a wall gain or the current strength. The koi still stays in view, moves smoothly, does not repeat and finds food. The tests allow this range on purpose, so that you can tune the look.

The survivors on the changed lines are a comment, a line that only changed its format, two tuning values of the U-turn turn rate, two equivalent changes to the random choice of the turn side, and two tuning values of the blink depth. Tests found one real defect during this work: the wall brake stopped the stroke after a U-turn.

The Rust survivors are the turn scale (equivalent for the test grid, a small fin change in the real grid) and two changes to the phase formula that still give different frames.
