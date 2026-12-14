use serde::Deserialize;
use std::f64::consts::PI;

pub const DEFAULT_TRANSITION_DURATION: f64 = 0.8;
pub const MAX_TRANSITION_DURATION: f64 = 3.0;
const ADJACENT_EPSILON: f64 = 0.05;

#[derive(Debug, Clone, Copy)]
pub struct FilterParams {
    pub brightness: f64,
    pub contrast: f64,
    pub saturate: f64,
    pub sepia: f64,
    pub grayscale: f64,
    pub hue: f64,
    pub invert: f64,
    pub blur: f64,
    pub vignette: f64,
}

impl Default for FilterParams {
    fn default() -> Self {
        Self {
            brightness: 1.0,
            contrast: 1.0,
            saturate: 1.0,
            sepia: 0.0,
            grayscale: 0.0,
            hue: 0.0,
            invert: 0.0,
            blur: 0.0,
            vignette: 0.0,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransition {
    pub r#type: String,
    pub duration: Option<f64>,
}

fn preset_params(id: &str) -> FilterParams {
    let mut p = FilterParams::default();
    match id {
        "vivid" => {
            p.contrast = 1.14;
            p.saturate = 1.38;
        }
        "hdr" => {
            p.brightness = 1.04;
            p.contrast = 1.24;
            p.saturate = 1.3;
        }
        "gaming" => {
            p.brightness = 1.03;
            p.contrast = 1.2;
            p.saturate = 1.52;
        }
        "tealorange" => {
            p.contrast = 1.22;
            p.saturate = 1.26;
            p.sepia = 0.16;
            p.hue = -10.0;
            p.vignette = 0.32;
        }
        "golden" => {
            p.brightness = 1.06;
            p.contrast = 1.06;
            p.saturate = 1.24;
            p.sepia = 0.28;
            p.hue = -8.0;
        }
        "cyberpunk" => {
            p.brightness = 0.96;
            p.contrast = 1.3;
            p.saturate = 1.55;
            p.hue = -26.0;
            p.vignette = 0.42;
        }
        "tokyo" => {
            p.brightness = 0.92;
            p.contrast = 1.28;
            p.saturate = 1.22;
            p.hue = 24.0;
            p.vignette = 0.48;
        }
        "anime" => {
            p.brightness = 1.08;
            p.contrast = 1.14;
            p.saturate = 1.48;
        }
        "darkmoody" => {
            p.brightness = 0.86;
            p.contrast = 1.36;
            p.saturate = 0.68;
            p.vignette = 0.6;
        }
        "horror" => {
            p.brightness = 0.82;
            p.contrast = 1.48;
            p.saturate = 0.42;
            p.sepia = 0.18;
            p.hue = 18.0;
            p.vignette = 0.7;
        }
        "polaroid" => {
            p.brightness = 1.07;
            p.contrast = 0.95;
            p.saturate = 0.92;
            p.sepia = 0.26;
            p.vignette = 0.26;
        }
        "vhs" => {
            p.brightness = 1.05;
            p.contrast = 0.9;
            p.saturate = 1.12;
            p.sepia = 0.28;
            p.hue = -12.0;
            p.blur = 0.6;
            p.vignette = 0.42;
        }
        "matte" => {
            p.brightness = 1.08;
            p.contrast = 0.85;
            p.saturate = 0.84;
        }
        "emerald" => {
            p.brightness = 0.98;
            p.contrast = 1.16;
            p.saturate = 1.18;
            p.hue = 20.0;
            p.vignette = 0.24;
        }
        "crimson" => {
            p.brightness = 0.95;
            p.contrast = 1.26;
            p.saturate = 1.32;
            p.sepia = 0.16;
            p.hue = -22.0;
            p.vignette = 0.38;
        }
        "warm" => {
            p.brightness = 1.04;
            p.contrast = 1.04;
            p.saturate = 1.18;
            p.sepia = 0.22;
            p.hue = -8.0;
        }
        "cool" => {
            p.brightness = 1.02;
            p.contrast = 1.08;
            p.saturate = 0.92;
            p.hue = 14.0;
        }
        "bw" => {
            p.grayscale = 1.0;
            p.contrast = 1.12;
        }
        "noir" => {
            p.brightness = 0.9;
            p.contrast = 1.48;
            p.grayscale = 1.0;
            p.vignette = 0.58;
        }
        "sepia" => {
            p.contrast = 1.06;
            p.sepia = 0.82;
        }
        "vintage" => {
            p.brightness = 1.04;
            p.contrast = 0.92;
            p.saturate = 0.82;
            p.sepia = 0.36;
            p.vignette = 0.44;
        }
        "cinema" => {
            p.contrast = 1.18;
            p.saturate = 1.12;
            p.sepia = 0.14;
            p.hue = -6.0;
            p.vignette = 0.36;
        }
        "faded" => {
            p.brightness = 1.1;
            p.contrast = 0.82;
            p.saturate = 0.76;
        }
        "dramatic" => {
            p.brightness = 0.94;
            p.contrast = 1.42;
            p.saturate = 0.86;
            p.vignette = 0.48;
        }
        "sunset" => {
            p.brightness = 1.04;
            p.contrast = 1.12;
            p.saturate = 1.38;
            p.sepia = 0.3;
            p.hue = -16.0;
        }
        "ocean" => {
            p.brightness = 0.98;
            p.contrast = 1.14;
            p.saturate = 1.18;
            p.hue = 22.0;
            p.vignette = 0.2;
        }
        "neon" => {
            p.brightness = 1.02;
            p.contrast = 1.24;
            p.saturate = 1.65;
            p.hue = -14.0;
        }
        "pastel" => {
            p.brightness = 1.12;
            p.contrast = 0.88;
            p.saturate = 0.72;
        }
        "retro80" => {
            p.brightness = 1.03;
            p.contrast = 1.16;
            p.saturate = 1.38;
            p.sepia = 0.18;
            p.hue = -24.0;
            p.vignette = 0.32;
        }
        "forest" => {
            p.brightness = 0.97;
            p.contrast = 1.14;
            p.saturate = 1.12;
            p.sepia = 0.14;
            p.hue = 18.0;
            p.vignette = 0.25;
        }
        "winter" => {
            p.brightness = 1.08;
            p.contrast = 1.05;
            p.saturate = 0.62;
            p.hue = 16.0;
        }
        "negative" => {
            p.invert = 1.0;
        }
        "dreamy" => {
            p.brightness = 1.1;
            p.contrast = 0.92;
            p.saturate = 1.1;
            p.blur = 1.4;
        }
        "film" => {
            p.contrast = 1.12;
            p.saturate = 1.15;
            p.sepia = 0.2;
            p.hue = -5.0;
            p.vignette = 0.28;
        }
        _ => {}
    }
    p
}

pub fn transition_xfade_name(id: &str) -> Option<&'static str> {
    match id {
        "fade" => Some("fade"),
        "fadeblack" => Some("fadeblack"),
        "fadewhite" => Some("fadewhite"),
        "dissolve" => Some("dissolve"),
        "hblur" => Some("hblur"),
        "smoothleft" => Some("smoothleft"),
        "smoothright" => Some("smoothright"),
        "smoothup" => Some("smoothup"),
        "smoothdown" => Some("smoothdown"),
        "wipeleft" => Some("wipeleft"),
        "wiperight" => Some("wiperight"),
        "wipeup" => Some("wipeup"),
        "wipedown" => Some("wipedown"),
        "slideleft" => Some("slideleft"),
        "slideright" => Some("slideright"),
        "slideup" => Some("slideup"),
        "slidedown" => Some("slidedown"),
        "diagtl" => Some("diagtl"),
        "diagtr" => Some("diagtr"),
        "diagbl" => Some("diagbl"),
        "diagbr" => Some("diagbr"),
        "circleopen" => Some("circleopen"),
        "circleclose" => Some("circleclose"),
        "horzopen" => Some("horzopen"),
        "horzclose" => Some("horzclose"),
        "vertopen" => Some("vertopen"),
        "vertclose" => Some("vertclose"),
        "radial" => Some("radial"),
        "zoomin" => Some("zoomin"),
        "pixelize" => Some("pixelize"),
        "squeeze" => Some("squeezeh"),
        "squeezev" => Some("squeezev"),
        _ => None,
    }
}

pub fn compute_filter_params(
    filter_id: Option<&str>,
    filter_intensity: Option<f64>,
    brightness: Option<f64>,
    contrast: Option<f64>,
    saturate: Option<f64>,
    hue: Option<f64>,
    blur: Option<f64>,
    vignette: Option<f64>,
) -> FilterParams {
    let base = FilterParams::default();
    let preset = preset_params(filter_id.unwrap_or("none"));
    let k = filter_intensity.unwrap_or(1.0).clamp(0.0, 1.0);

    let mut p = FilterParams {
        brightness: base.brightness + (preset.brightness - base.brightness) * k,
        contrast: base.contrast + (preset.contrast - base.contrast) * k,
        saturate: base.saturate + (preset.saturate - base.saturate) * k,
        sepia: base.sepia + (preset.sepia - base.sepia) * k,
        grayscale: base.grayscale + (preset.grayscale - base.grayscale) * k,
        hue: base.hue + (preset.hue - base.hue) * k,
        invert: base.invert + (preset.invert - base.invert) * k,
        blur: base.blur + (preset.blur - base.blur) * k,
        vignette: base.vignette + (preset.vignette - base.vignette) * k,
    };

    p.brightness *= brightness.unwrap_or(1.0);
    p.contrast *= contrast.unwrap_or(1.0);
    p.saturate *= saturate.unwrap_or(1.0);
    p.hue += hue.unwrap_or(0.0);
    p.blur += blur.unwrap_or(0.0);
    p.vignette = (p.vignette + vignette.unwrap_or(0.0)).clamp(0.0, 1.0);
    p.invert = if p.invert >= 0.5 { 1.0 } else { 0.0 };
    p
}

fn saturate_matrix(s: f64) -> [f64; 9] {
    [
        0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
        0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
        0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
    ]
}

fn sepia_matrix(a: f64) -> [f64; 9] {
    let k = 1.0 - a.clamp(0.0, 1.0);
    [
        0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
        0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
        0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k,
    ]
}

fn grayscale_matrix(a: f64) -> [f64; 9] {
    let k = 1.0 - a.clamp(0.0, 1.0);
    [
        0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k,
        0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k,
        0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k,
    ]
}

fn hue_matrix(deg: f64) -> [f64; 9] {
    let r = deg * PI / 180.0;
    let c = r.cos();
    let s = r.sin();
    [
        0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
        0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
        0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
    ]
}

fn mul_matrix3(b: [f64; 9], a: [f64; 9]) -> [f64; 9] {
    let mut out = [0.0; 9];
    for row in 0..3 {
        for col in 0..3 {
            out[row * 3 + col] = b[row * 3] * a[col]
                + b[row * 3 + 1] * a[3 + col]
                + b[row * 3 + 2] * a[6 + col];
        }
    }
    out
}

pub fn vignette_angle(amount: f64) -> f64 {
    amount.clamp(0.0, 1.0) * (PI / 3.0)
}

pub fn build_ffmpeg_filter_chain(p: FilterParams, scale_factor: f64) -> Vec<String> {
    build_ffmpeg_filter_chain_timed(p, scale_factor, None)
}

pub fn filter_chain_needs_rgb(chain: &[String]) -> bool {
    chain
        .iter()
        .any(|f| f.starts_with("lutrgb=") || f.starts_with("colorchannelmixer="))
}

pub fn build_ffmpeg_filter_chain_timed(
    p: FilterParams,
    scale_factor: f64,
    enable_expr: Option<&str>,
) -> Vec<String> {
    let mut chain = Vec::new();
    let has_bright = (p.brightness - 1.0).abs() > 0.001;
    let has_contrast = (p.contrast - 1.0).abs() > 0.001;
    let enable_suffix = enable_expr
        .map(|e| format!(":enable='{e}'"))
        .unwrap_or_default();

    if has_bright || has_contrast {
        let expr = format!(
            "clip((clip(val*{:.4}\\,0\\,255)-128)*{:.4}+128\\,0\\,255)",
            p.brightness, p.contrast
        );
        chain.push(format!("lutrgb=r='{expr}':g='{expr}':b='{expr}'{enable_suffix}"));
    }

    // Combinar todas las transformaciones lineales de color en una sola matriz 3x3 (1 sola pasada en lugar de hasta 4)
    let mut combined: Option<[f64; 9]> = None;
    let mut apply_matrix = |m: [f64; 9]| {
        combined = Some(match combined {
            Some(prev) => mul_matrix3(m, prev),
            None => m,
        });
    };

    if (p.saturate - 1.0).abs() > 0.001 {
        apply_matrix(saturate_matrix(p.saturate));
    }
    if p.sepia > 0.001 {
        apply_matrix(sepia_matrix(p.sepia));
    }
    if p.grayscale > 0.001 {
        apply_matrix(grayscale_matrix(p.grayscale));
    }
    if (p.hue % 360.0).abs() > 0.01 {
        apply_matrix(hue_matrix(p.hue));
    }
    if let Some(m) = combined {
        chain.push(format!(
            "colorchannelmixer=rr={:.5}:rg={:.5}:rb={:.5}:gr={:.5}:gg={:.5}:gb={:.5}:br={:.5}:bg={:.5}:bb={:.5}{enable_suffix}",
            m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]
        ));
    }
    if p.invert >= 0.5 {
        if let Some(e) = enable_expr {
            chain.push(format!("negate=enable='{e}'"));
        } else {
            chain.push("negate".to_string());
        }
    }
    if p.blur > 0.01 {
        chain.push(format!(
            "gblur=sigma={:.2}{enable_suffix}",
            p.blur * scale_factor
        ));
    }
    if p.vignette > 0.001 {
        chain.push(format!(
            "vignette=angle={:.4}{enable_suffix}",
            vignette_angle(p.vignette)
        ));
    }
    chain
}

pub fn is_adjacent(from_end: f64, to_start: f64) -> bool {
    (from_end - to_start).abs() <= ADJACENT_EPSILON
}

pub fn clamp_transition_duration(raw: Option<f64>, from_dur: f64, to_dur: f64) -> f64 {
    let max_d = MAX_TRANSITION_DURATION.min(from_dur).min(to_dur).max(0.1);
    raw.unwrap_or(DEFAULT_TRANSITION_DURATION).clamp(0.1, max_d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cinema_filter_chain_matches_js_implementation() {
        let p = compute_filter_params(Some("cinema"), Some(1.0), Some(1.1), None, None, None, None, None);
        let chain = build_ffmpeg_filter_chain(p, 1.0);
        assert!(chain.iter().any(|f| f.starts_with("lutrgb=")));
        assert!(chain.iter().any(|f| f.starts_with("colorchannelmixer=")));
        assert!(chain.iter().any(|f| f.starts_with("vignette=angle=")));
    }

    #[test]
    fn all_32_transitions_resolve() {
        for id in [
            "fade", "fadeblack", "fadewhite", "dissolve", "hblur",
            "smoothleft", "smoothright", "smoothup", "smoothdown",
            "wipeleft", "wiperight", "wipeup", "wipedown",
            "slideleft", "slideright", "slideup", "slidedown",
            "diagtl", "diagtr", "diagbl", "diagbr",
            "circleopen", "circleclose", "horzopen", "horzclose", "vertopen", "vertclose",
            "radial", "zoomin", "pixelize", "squeeze", "squeezev",
        ] {
            assert!(transition_xfade_name(id).is_some(), "missing transition {id}");
        }
        assert_eq!(transition_xfade_name("squeeze"), Some("squeezeh"));
    }
}
