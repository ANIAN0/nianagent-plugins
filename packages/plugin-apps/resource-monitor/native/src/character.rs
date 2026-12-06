use image::{ImageReader, RgbaImage, imageops::FilterType};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
};

pub struct Media {
    pub sheet: RgbaImage,
    pub frames: u32,
    pub fps: f64,
    pub loops: bool,
    pub sound: Option<PathBuf>,
}

pub struct Character {
    pub actions: HashMap<String, Media>,
    mappings: HashMap<String, Vec<String>>,
    pub width: f64,
    pub height: f64,
    pub anchor: (f64, f64),
    pub ring: [[u8; 3]; 3],
}

fn asset(directory: &Path, value: &Value, extensions: &[&str]) -> Option<PathBuf> {
    let path = Path::new(value.as_str()?);
    if !path
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
        || !extensions.contains(&path.extension()?.to_str()?)
    {
        return None;
    }
    let file = directory.join(path).canonicalize().ok()?;
    let metadata = fs::metadata(&file).ok()?;
    (file.starts_with(directory) && metadata.is_file() && metadata.len() <= 2 * 1024 * 1024)
        .then_some(file)
}

pub fn validate_image(data: &Value, root: Option<&PathBuf>) -> bool {
    let Some(directory) = data["directory"]
        .as_str()
        .and_then(|value| Path::new(value).canonicalize().ok())
    else {
        return false;
    };
    if root.and_then(|path| path.canonicalize().ok()).as_deref() != directory.parent() {
        return false;
    }
    let Some(path) = asset(&directory, &data["path"], &["png", "webp"]) else {
        return false;
    };
    let bounded = ImageReader::open(&path)
        .ok()
        .and_then(|reader| reader.into_dimensions().ok())
        .is_some_and(|(w, h)| w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 3_000_000);
    bounded && ImageReader::open(&path).is_ok_and(|reader| reader.decode().is_ok())
}

impl Media {
    fn load(directory: &Path, item: &Value) -> Option<Self> {
        let media = &item["media"];
        let path = asset(directory, &media["src"], &["png", "webp"])?;
        let frames = media["frames"].as_u64().unwrap_or(1).clamp(1, 16) as u32;
        let (width, height) = ImageReader::open(&path).ok()?.into_dimensions().ok()?;
        if width == 0
            || height == 0
            || u64::from(width) * u64::from(height) > 3_000_000
            || width % frames != 0
        {
            return None;
        }
        let original = ImageReader::open(&path).ok()?.decode().ok()?.to_rgba8();
        let width = width / frames;
        let longest = width.max(height);
        let frame_width = (144 * width / longest).max(1);
        let frame_height = (144 * height / longest).max(1);
        let mut sheet = RgbaImage::new(frame_width * frames, frame_height);
        for frame in 0..frames {
            let crop = image::imageops::crop_imm(&original, frame * width, 0, width, height);
            let resized =
                image::imageops::resize(&*crop, frame_width, frame_height, FilterType::Triangle);
            image::imageops::replace(&mut sheet, &resized, i64::from(frame * frame_width), 0);
        }
        Some(Self {
            sheet,
            frames,
            fps: media["fps"].as_f64().unwrap_or(1.0).clamp(0.1, 12.0),
            loops: media["loop"] != false,
            sound: asset(directory, &item["sound"], &["wav"]),
        })
    }
}

fn rgb(value: &Value) -> Option<[u8; 3]> {
    let hex = value.as_str()?.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let rgb = u32::from_str_radix(hex, 16).ok()?;
    Some([(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8])
}

impl Character {
    pub fn load(data: &Value, roots: &[PathBuf]) -> Option<Self> {
        let directory = Path::new(data["directory"].as_str()?).canonicalize().ok()?;
        if !directory.parent().is_some_and(|parent| {
            roots
                .iter()
                .any(|root| root.canonicalize().is_ok_and(|root| parent == root))
        }) {
            return None;
        }
        let manifest = &data["manifest"];
        let mut actions = HashMap::new();
        for action in manifest["actions"].as_array()? {
            if let Some(media) = Media::load(&directory, action) {
                actions.insert(action["id"].as_str()?.to_owned(), media);
            }
        }
        let mut mappings = HashMap::new();
        for (state, ids) in manifest["stateMap"].as_object()? {
            let decoded = ids
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .filter(|id| actions.contains_key(*id))
                .map(str::to_owned)
                .collect::<Vec<_>>();
            if !decoded.is_empty() {
                mappings.insert(state.clone(), decoded);
            }
        }
        mappings.get("idle")?;
        let size = &manifest["naturalSize"];
        let anchor = &manifest["anchor"];
        let theme = &manifest["theme"];
        Some(Self {
            actions,
            mappings,
            width: size["width"].as_f64()?.clamp(32.0, 1536.0),
            height: size["height"].as_f64()?.clamp(32.0, 1536.0),
            anchor: (
                anchor["x"].as_f64()?.clamp(0.0, 1.0),
                anchor["y"].as_f64()?.clamp(0.0, 1.0),
            ),
            ring: [
                rgb(&theme["ringIdle"])?,
                rgb(&theme["ringWork"])?,
                rgb(&theme["ringAlert"])?,
            ],
        })
    }

    pub fn action(&self, state: &str, variation: usize) -> Option<&Media> {
        let ids = self
            .mappings
            .get(state)
            .or_else(|| self.mappings.get("idle"))?;
        self.actions.get(&ids[variation % ids.len()])
    }
}
