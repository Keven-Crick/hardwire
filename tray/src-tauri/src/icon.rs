//! The icon for each state: the H of wires from Hardwire's icon.svg, and a mark in its corner. The mark also has another shape in
//! each state, because macOS draws the icon in one colour, and not everybody can tell green from red.

use hardwire_supervisor::State;
use tauri::image::Image;

/// In pixels. macOS draws it 22 points high, which is this on a Retina display. The others make it smaller themselves.
const SIZE: u32 = if cfg!(target_os = "macos") {
    44
} else if cfg!(windows) {
    32
} else {
    48
};

/// macOS takes only the shape, and the colour that suits the menu bar. Elsewhere the icon has the black ground of icon.svg, which can
/// be seen on a light and on a dark bar.
const IS_SHAPE: bool = cfg!(target_os = "macos");

type Point = (f32, f32);

// As in icon.svg, which is 32 wide.
const WIRES: [(Point, Point); 5] = [
    ((10.0, 10.4), (10.0, 21.6)),
    ((22.0, 10.4), (22.0, 21.6)),
    ((10.0, 18.2), (13.6, 18.2)),
    ((13.6, 18.2), (18.4, 13.8)),
    ((18.4, 13.8), (22.0, 13.8)),
];
const PADS: [Point; 4] = [(10.0, 8.0), (10.0, 24.0), (22.0, 8.0), (22.0, 24.0)];
const MARK: Point = (24.8, 24.8);

const PLATINUM: [f32; 3] = [230.0, 231.0, 238.0];
const GREEN: [f32; 3] = [95.0, 207.0, 138.0];
const RED: [f32; 3] = [255.0, 107.0, 122.0];
const GREY: [f32; 3] = [138.0, 144.0, 153.0];

pub fn draw(state: State) -> Image<'static> {
    let pixel = 32.0 / SIZE as f32;
    // How much of a pixel is inside of a shape whose edge is this far away. Inside, the distance is negative.
    let inside = |distance: f32| (0.5 - distance / pixel).clamp(0.0, 1.0);
    let mix = |a: f32, b: f32, share: f32| a + (b - a) * share;
    let colour = match state {
        State::Stopped => GREY,
        State::Starting | State::Running | State::Updating => GREEN,
        State::Error => RED,
    };
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let at = ((x as f32 + 0.5) * pixel, (y as f32 + 0.5) * pixel);
            let mark = inside(to_mark(state, at));
            let wires = inside(to_wires(at)) * (1.0 - inside(apart(at, MARK) - 7.4));
            let (rgb, alpha) = if IS_SHAPE {
                ([0.0; 3], mark.max(wires))
            } else {
                let rgb = [0, 1, 2].map(|i| mix(PLATINUM[i] * wires, colour[i], mark));
                (rgb, inside(to_ground(at)).max(mark))
            };
            rgba.extend(rgb.map(|part| part.round() as u8));
            rgba.push((alpha * 255.0).round() as u8);
        }
    }
    Image::new_owned(rgba, SIZE, SIZE)
}

/// A disc runs, half a disc is on its way, a ring is off, a cross has failed.
fn to_mark(state: State, at: Point) -> f32 {
    let away = apart(at, MARK);
    let disc = away - 5.2;
    let ring = (away - 4.2).abs() - 1.0;
    match state {
        State::Running => disc,
        State::Starting | State::Updating => ring.min(disc.max(at.0 - MARK.0)),
        State::Stopped => ring,
        State::Error => {
            let arm = |x: f32, y: f32| {
                let end = |by: f32| (MARK.0 + by * x, MARK.1 + by * y);
                to_line(at, (end(-3.4), end(3.4)))
            };
            arm(1.0, 1.0).min(arm(1.0, -1.0)) - 1.4
        }
    }
}

fn to_wires(at: Point) -> f32 {
    let wires = WIRES.map(|wire| to_line(at, wire));
    let pads = PADS.map(|pad| (apart(at, pad) - 2.3).abs());
    wires.into_iter().chain(pads).fold(f32::MAX, f32::min) - 1.1
}

fn to_ground(at: Point) -> f32 {
    let beyond = |x: f32| ((x - 16.0).abs() - 9.0).max(0.0);
    beyond(at.0).hypot(beyond(at.1)) - 7.0
}

fn to_line(at: Point, (from, to): (Point, Point)) -> f32 {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    let along = ((at.0 - from.0) * dx + (at.1 - from.1) * dy) / (dx * dx + dy * dy);
    let along = along.clamp(0.0, 1.0);
    apart(at, (from.0 + along * dx, from.1 + along * dy))
}

fn apart(a: Point, b: Point) -> f32 {
    (a.0 - b.0).hypot(a.1 - b.1)
}
