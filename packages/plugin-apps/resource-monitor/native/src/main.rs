#![windows_subsystem = "windows"]

mod character;
use character::{Character, Media};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    io::{self, BufRead, Write},
    mem::{size_of, zeroed},
    os::windows::ffi::OsStrExt,
    path::PathBuf,
    ptr::{null, null_mut},
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_NODEFAULT},
    System::{LibraryLoader::GetModuleHandleW, Power::*},
    UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const JSON_READY: u32 = WM_APP + 1;
const JSON_CLOSED: u32 = WM_APP + 2;
const REPAINT: u32 = WM_APP + 3;
const WM_MOUSELEAVE: u32 = 0x02A3;
const TICK: usize = 1;
const CLICK: usize = 2;
const DRAG: usize = 3;
const MAX_LINE: usize = 256 * 1024;
const ALPHA_HIT: u8 = 32;
const BAR_H: f64 = 54.0;
const BAR_CY: f64 = 19.0;
const CAPSULE_W: f64 = 108.0;
const CAPSULE_H: f64 = 30.0;
const BUTTON_CANVAS_W: f64 = 144.0;
const BUTTON_CANVAS_H: f64 = 58.0;
const BUTTON_CY: f64 = 23.0;

thread_local! {
    static ENTRY: RefCell<Option<Entry>> = const { RefCell::new(None) };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Segment {
    App,
    Pet,
    Panel,
    Body,
}

struct Drag {
    cursor: POINT,
    origin: POINT,
    moved: bool,
}

struct Entry {
    tx: SyncSender<Value>,
    rx: Receiver<Value>,
    roots: Vec<PathBuf>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    dpi: u32,
    left: bool,
    free: bool,
    position: Value,
    pixels: Vec<u8>,
    drag: Option<Drag>,
    pet: bool,
    size: u32,
    opacity: f64,
    avoid_fullscreen: bool,
    power_mode: String,
    dnd: bool,
    mute_sounds: bool,
    hovered: Option<Segment>,
    pressed: Option<Segment>,
    panel_open: bool,
    dark: bool,
    hidden: bool,
    started: bool,
    welcome: bool,
    last_seq: u64,
    prefs_seq: u64,
    character_seq: u64,
    waiting_snapshot: bool,
    req: u64,
    phase: String,
    approvals: u64,
    character: Option<Character>,
    prepared: Option<(String, Character)>,
    variation: usize,
    effect: Option<(&'static str, Instant)>,
    effect_started: Instant,
    rendered: Option<(String, u32, Option<Segment>, Option<Segment>)>,
    last_events: std::collections::VecDeque<String>,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn point(x: i32, y: i32) -> POINT {
    POINT { x, y }
}

fn packed_point(value: LPARAM) -> POINT {
    point(value as i16 as i32, (value >> 16) as i16 as i32)
}

fn work_area(at: POINT) -> (RECT, u32, String) {
    unsafe {
        let monitor = MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFOEXW = zeroed();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        GetMonitorInfoW(monitor, &mut info.monitorInfo);
        let mut dpi = 96;
        let mut y_dpi = 96;
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut y_dpi) != 0 {
            dpi = 96;
        }
        let name_len = info
            .szDevice
            .iter()
            .position(|part| *part == 0)
            .unwrap_or(info.szDevice.len());
        (
            info.monitorInfo.rcWork,
            dpi,
            String::from_utf16_lossy(&info.szDevice[..name_len]),
        )
    }
}

fn fullscreen(hwnd: HWND) -> bool {
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null()
            || foreground == hwnd
            || foreground == GetDesktopWindow()
            || foreground == GetShellWindow()
        {
            return false;
        }
        let mut class = [0_u16; 64];
        let len = GetClassNameW(foreground, class.as_mut_ptr(), class.len() as i32) as usize;
        if matches!(
            String::from_utf16_lossy(&class[..len]).as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd"
        ) {
            return false;
        }
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        let mut rect: RECT = zeroed();
        if GetWindowRect(foreground, &mut rect) == 0
            || GetMonitorInfoW(
                MonitorFromWindow(foreground, MONITOR_DEFAULTTONEAREST),
                &mut info,
            ) == 0
        {
            return false;
        }
        rect.left >= info.rcMonitor.left - 2
            && rect.top >= info.rcMonitor.top - 2
            && rect.right <= info.rcMonitor.right + 2
            && rect.bottom <= info.rcMonitor.bottom + 2
            && rect.left <= info.rcMonitor.left
            && rect.top <= info.rcMonitor.top
            && rect.right >= info.rcMonitor.right
            && rect.bottom >= info.rcMonitor.bottom
    }
}

impl Entry {
    fn request(&mut self, method: &str, params: Value) {
        self.req += 1;
        if self.tx.try_send(json!({
            "type": "request", "reqId": self.req.to_string(), "method": method, "params": params,
        })).is_err() {
            eprintln!("The overlay output pipe is unavailable.");
        }
    }

    fn message(&mut self, hwnd: HWND, message: Value) {
        if message["type"] == "welcome" && !self.welcome && message["protocolVersion"] == 1 {
            self.welcome = true;
            self.last_seq = 0;
            self.prefs_seq = 0;
            self.character_seq = 0;
            return;
        }
        if !self.welcome {
            return;
        }
        if message["type"] == "response" {
            if message["ok"] == false {
                eprintln!("Overlay request failed: {}", message["error"]);
            }
            return;
        }
        if message["type"] == "request" && message["method"] == "character.checkImage" {
            if let Some(id) = message["reqId"].as_str() {
                let ok = character::validate_image(&message["params"], self.roots.get(1));
                let _ = self
                    .tx
                    .try_send(json!({ "type": "response", "reqId": id, "ok": ok }));
            }
            return;
        }
        if message["type"] == "request" && message["method"] == "character.prepare" {
            if let Some(id) = message["reqId"].as_str() {
                self.prepared = Character::load(&message["params"], &self.roots)
                    .map(|character| (id.to_owned(), character));
                let _ = self.tx.try_send(json!({
                    "type": "response", "reqId": id, "ok": self.prepared.is_some(),
                }));
            }
            return;
        }
        if message["type"] == "request" && message["method"] == "character.apply" {
            if let Some(id) = message["reqId"].as_str() {
                let params = &message["params"];
                let seq = params["seq"].as_u64().unwrap_or(0);
                let ok = seq > self.character_seq
                    && self
                        .prepared
                        .as_ref()
                        .is_some_and(|(key, _)| params["prepared"] == key.as_str());
                if ok {
                    self.character_seq = seq;
                    self.character = self.prepared.take().map(|(_, character)| character);
                    self.effect = None;
                    self.effect_started = Instant::now();
                    self.fit_current_size();
                    if self.started {
                        self.rendered = None;
                        self.tick(hwnd);
                    }
                }
                let _ = self
                    .tx
                    .try_send(json!({ "type": "response", "reqId": id, "ok": ok }));
            }
            return;
        }
        if message["type"] != "event" {
            return;
        }
        let data = &message["data"];
        let seq = message["seq"].as_u64().unwrap_or(0);
        match message["stream"].as_str() {
            Some("agent.activity") => {
                let snapshot = message["snapshot"] == true;
                if seq <= self.last_seq || (self.waiting_snapshot && !snapshot) {
                    return;
                }
                if !snapshot && seq != self.last_seq + 1 {
                    self.waiting_snapshot = true;
                    self.request("stream.resync", json!({ "stream": "agent.activity" }));
                    return;
                }
                self.waiting_snapshot = false;
                self.last_seq = seq;
                let phase = data["phase"].as_str().unwrap_or("idle");
                if self.phase != phase {
                    self.phase = phase.to_owned();
                    self.effect_started = Instant::now();
                    self.variation = self.variation.wrapping_add(1);
                }
                self.approvals = data["pendingApprovals"].as_u64().unwrap_or(0);
            }
            Some("agent.run.finished") if self.started && self.last_seq > 0 => {
                let Some(event_id) = message["eventId"].as_str() else {
                    return;
                };
                if self.last_events.iter().any(|id| id == event_id) {
                    return;
                }
                if self.last_events.len() == 32 {
                    self.last_events.pop_front();
                }
                self.last_events.push_back(event_id.to_owned());
                if !self.dnd {
                    match data["outcome"].as_str() {
                        Some("succeeded") => self.effect("success"),
                        Some("failed") => self.effect("error"),
                        _ => {}
                    }
                }
            }
            Some("hotkey") => match data["action"].as_str() {
                Some("pet.panel") if self.started => self.panel(),
                Some("pet.shape") if self.started => self.toggle_shape(),
                _ => {}
            },
            Some("panel.visibility") => self.panel_open = data["visible"] == true,
            Some("prefs.updated") if seq > self.prefs_seq => {
                self.prefs_seq = seq;
                let overlay = &data["overlay"];
                let available = self.character.is_some();
                self.pet = available && overlay["entryMode"] == "pet";
                self.size = match overlay["size"].as_str() {
                    Some("sm") => 80,
                    Some("lg") => 132,
                    _ => 104,
                };
                self.opacity = overlay["opacity"].as_f64().unwrap_or(1.0);
                self.dnd = overlay["dnd"] == true;
                self.mute_sounds = overlay["muteSounds"] == true;
                self.avoid_fullscreen = overlay["avoidFullscreen"] != false;
                self.power_mode = overlay["powerSave"].as_str().unwrap_or("auto").into();
                let position = &overlay["position"];
                if self.position != *position && self.drag.is_none() {
                    self.position = position.clone();
                    self.free = position["dockMode"] != "edge";
                    self.left = position["dockSide"] == "left";
                    let monitor_id = position["monitorId"].as_str().unwrap_or("");
                    let anchor = point(
                        position["anchorX"].as_i64().unwrap_or(0) as i32,
                        position["anchorY"].as_i64().unwrap_or(0) as i32,
                    );
                    let monitor_probe = if self.free || monitor_id.is_empty() {
                        anchor
                    } else {
                        point(anchor.x + if self.left { 1 } else { -1 }, anchor.y)
                    };
                    let (work, dpi, name) = work_area(monitor_probe);
                    self.dpi = dpi;
                    self.x = if monitor_id.is_empty() || name != monitor_id {
                        if self.free {
                            work.right - 96
                        } else if self.left {
                            work.left
                        } else {
                            work.right
                        }
                    } else {
                        anchor.x
                    };
                    self.y = if monitor_id.is_empty() || name != monitor_id {
                        if self.free {
                            work.bottom - 108
                        } else {
                            work.top + (work.bottom - work.top) / 2
                        }
                    } else {
                        anchor.y
                    };
                }
                self.fit_current_size();
                if !available && overlay["entryMode"] == "pet" {
                    self.request("prefs.patch", json!({ "entryMode": "button" }));
                }
                self.started = true;
            }
            _ => return,
        }
        if self.started {
            self.rendered = None;
            self.tick(hwnd);
        }
    }

    fn pet_logical_side(&self) -> f64 {
        if let Some(character) = self.character.as_ref().filter(|_| self.pet) {
            (self.size as f64 * (character.width.max(character.height) / 512.0).clamp(0.65, 1.5))
                .round()
        } else {
            0.0
        }
    }

    fn logical_dimensions(&self) -> (f64, f64) {
        if self.pet && self.character.is_some() {
            let side = self.pet_logical_side();
            (side.max(BUTTON_CANVAS_W), side + BAR_H)
        } else {
            (BUTTON_CANVAS_W, BUTTON_CANVAS_H)
        }
    }

    fn dimensions(&self) -> (i32, i32) {
        let (lw, lh) = self.logical_dimensions();
        let scale = |value: f64| ((value * f64::from(self.dpi) + 48.0) / 96.0).round() as i32;
        (scale(lw), scale(lh))
    }

    fn capsule_segment_at(lx: f64, ly: f64, cx: f64, cy: f64) -> Option<Segment> {
        let d = rounded_rect_sd(
            lx,
            ly,
            cx,
            cy,
            CAPSULE_W / 2.0,
            CAPSULE_H / 2.0,
            CAPSULE_H / 2.0,
        );
        if d > 0.0 {
            return None;
        }
        let third = CAPSULE_W / 3.0;
        Some(if lx < cx - third * 0.5 {
            Segment::App
        } else if lx < cx + third * 0.5 {
            Segment::Panel
        } else {
            Segment::Pet
        })
    }

    fn segment_at(&self, x: i32, y: i32) -> Option<Segment> {
        if !(0..self.width).contains(&x) || !(0..self.height).contains(&y) {
            return None;
        }
        let (lw, lh) = self.logical_dimensions();
        let lx = (f64::from(x) + 0.5) * lw / f64::from(self.width);
        let ly = (f64::from(y) + 0.5) * lh / f64::from(self.height);
        if self.pet {
            let side = self.pet_logical_side();
            if ly >= side {
                if self.hovered.is_some() || self.pressed.is_some() {
                    return Self::capsule_segment_at(lx, ly - side, lw / 2.0, BAR_CY);
                }
            } else if self
                .pixels
                .get(((y * self.width + x) * 4 + 3) as usize)
                .is_some_and(|&alpha| alpha >= ALPHA_HIT)
            {
                return Some(Segment::Body);
            }
            return None;
        }
        Self::capsule_segment_at(lx, ly, BUTTON_CANVAS_W / 2.0, BUTTON_CY)
    }

    fn cursor_segment(&self) -> Option<Segment> {
        let mut cursor = point(0, 0);
        unsafe { GetCursorPos(&mut cursor) };
        let pos = self.location();
        self.segment_at(cursor.x - pos.x, cursor.y - pos.y)
    }

    // Transparent pixels pass clicks through. Keep the controls visible while the
    // pointer crosses the gap between the character and the controls.
    fn update_hover_after_leave(&mut self) {
        if self.hovered.is_none() {
            return;
        }
        let mut cursor = point(0, 0);
        let pos = self.location();
        let inside = unsafe { GetCursorPos(&mut cursor) } != 0
            && (0..self.width).contains(&(cursor.x - pos.x))
            && (0..self.height).contains(&(cursor.y - pos.y));
        self.hovered = (self.pet && inside).then_some(Segment::Body);
    }

    fn fit_current_size(&mut self) {
        if self.drag.is_some() || (!self.started && self.position.is_null()) {
            return;
        }
        let probe = point(
            self.x
                + if self.free {
                    0
                } else if self.left {
                    1
                } else {
                    -1
                },
            self.y,
        );
        let (work, _, _) = work_area(probe);
        let (width, height) = self.dimensions();
        let half = width / 2;
        if self.free {
            self.x = self
                .x
                .clamp(work.left + half, (work.right - half).max(work.left + half));
        }
        self.y = self.y.clamp(
            work.top + height / 2,
            (work.bottom - height / 2).max(work.top + height / 2),
        );
    }

    fn effect(&mut self, name: &'static str) {
        self.variation = self.variation.wrapping_add(1);
        self.effect_started = Instant::now();
        self.effect = Some((name, self.effect_started + Duration::from_millis(2200)));
        self.rendered = None;
        if self.pet
            && !self.dnd
            && !self.mute_sounds
            && let Some(sound) = self
                .character
                .as_ref()
                .and_then(|character| character.action(name, self.variation))
                .and_then(|action| action.sound.as_ref())
        {
            let path: Vec<u16> = sound.as_os_str().encode_wide().chain([0]).collect();
            unsafe {
                PlaySoundW(
                    path.as_ptr(),
                    null_mut(),
                    SND_FILENAME | SND_ASYNC | SND_NODEFAULT,
                )
            };
        }
    }

    fn tick(&mut self, hwnd: HWND) {
        if !self.started {
            return;
        }
        let hide = self.drag.is_none() && self.avoid_fullscreen && fullscreen(hwnd);
        if hide {
            if !self.hidden {
                unsafe { ShowWindow(hwnd, SW_HIDE) };
                self.hidden = true;
            }
            unsafe { SetTimer(hwnd, TICK, 500, None) };
            return;
        }
        if self
            .effect
            .is_some_and(|(_, expires)| Instant::now() >= expires)
        {
            self.effect = None;
            self.rendered = None;
        }
        let mood = if self.approvals > 0 {
            "attention"
        } else {
            self.effect.map(|(mood, _)| mood).unwrap_or(&self.phase)
        };
        let reduced = self.power_mode == "on" || (self.power_mode == "auto" && battery_power());
        let character = self.character.as_ref().filter(|_| self.pet);
        let media = character.and_then(|character| character.action(mood, self.variation));
        let rate = media.filter(|asset| asset.frames > 1).map_or(0.0, |asset| {
            if reduced {
                asset.fps.min(2.0)
            } else {
                asset.fps
            }
        });
        let frame = media.map_or(0, |asset| {
            let elapsed = self.effect_started.elapsed().as_secs_f64();
            let frame = (elapsed * rate) as u32;
            if asset.loops {
                frame % asset.frames
            } else {
                frame.min(asset.frames - 1)
            }
        });
        let pulse = if self.pet || reduced {
            0
        } else {
            (self.effect_started.elapsed().as_millis() / 250 % 12) as u32
        };
        let key = (
            mood.to_owned(),
            if self.pet { frame } else { pulse },
            self.hovered,
            self.pressed,
        );
        if self.rendered.as_ref() != Some(&key) {
            (self.width, self.height) = self.dimensions();
            self.pixels = if let (Some(media), Some(character)) = (media, character) {
                self.draw_pet_view(media, frame, mood, character)
            } else {
                self.draw_button(mood)
            };
            if self.paint(hwnd) {
                self.rendered = Some(key);
            }
        }
        if self.hidden && self.rendered.is_some() {
            unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
            self.hidden = false;
        }
        let interval = if rate > 0.0 {
            (1000.0 / rate) as u32
        } else if !self.pet && !reduced {
            250
        } else {
            500
        };
        unsafe { SetTimer(hwnd, TICK, interval, None) };
    }

    fn location(&self) -> POINT {
        point(
            if self.free {
                self.x - self.width / 2
            } else if self.left {
                self.x
            } else {
                self.x - self.width
            },
            self.y - self.height / 2,
        )
    }

    fn paint(&self, hwnd: HWND) -> bool {
        let position = self.location();
        let size = SIZE {
            cx: self.width,
            cy: self.height,
        };
        let source = point(0, 0);
        unsafe {
            let screen = GetDC(null_mut());
            let dc = CreateCompatibleDC(screen);
            let mut info: BITMAPINFO = zeroed();
            info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = self.width;
            info.bmiHeader.biHeight = -self.height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let mut bits = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let mut updated = false;
            if !dc.is_null() && !bitmap.is_null() && !bits.is_null() {
                let old = SelectObject(dc, bitmap);
                std::ptr::copy_nonoverlapping(self.pixels.as_ptr(), bits.cast(), self.pixels.len());
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                updated = UpdateLayeredWindow(
                    hwnd, screen, &position, &size, dc, &source, 0, &blend, ULW_ALPHA,
                ) != 0;
                SelectObject(dc, old);
            }
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            if !dc.is_null() {
                DeleteDC(dc);
            }
            if !screen.is_null() {
                ReleaseDC(null_mut(), screen);
            }
            updated
        }
    }

    fn moved(&mut self, hwnd: HWND) {
        let Some(drag) = self.drag.as_mut() else {
            return;
        };
        let mut cursor = point(0, 0);
        unsafe { GetCursorPos(&mut cursor) };
        let dx = cursor.x - drag.cursor.x;
        let dy = cursor.y - drag.cursor.y;
        if !drag.moved && dx.abs().max(dy.abs()) < 4 {
            return;
        }
        drag.moved = true;
        let (_, dpi, _) = work_area(cursor);
        self.x = drag.origin.x + dx;
        self.y = drag.origin.y + dy;
        if self.dpi != dpi {
            self.dpi = dpi;
            self.rendered = None;
            self.tick(hwnd);
        } else {
            let pos = self.location();
            unsafe {
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    pos.x,
                    pos.y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                )
            };
        }
    }

    fn snap(&mut self, hwnd: HWND) {
        let probe = point(
            self.x
                + if self.free {
                    0
                } else if self.left {
                    1
                } else {
                    -1
                },
            self.y,
        );
        let (work, dpi, monitor_id) = work_area(probe);
        self.dpi = dpi;
        self.left = self.x - work.left < work.right - self.x;
        if self.free {
            let half = self.dimensions().0 / 2;
            self.x = self
                .x
                .clamp(work.left + half, (work.right - half).max(work.left + half));
        } else {
            self.x = if self.left { work.left } else { work.right };
        }
        let half = self.dimensions().1 / 2;
        self.y = self
            .y
            .clamp(work.top + half, (work.bottom - half).max(work.top + half));
        self.rendered = None;
        self.tick(hwnd);
        let position = json!({
            "monitorId": monitor_id, "anchorX": self.x, "anchorY": self.y,
            "dockSide": if self.left { "left" } else { "right" },
            "dockMode": if self.free { "free" } else { "edge" },
        });
        self.position = position.clone();
        self.request("prefs.patch", json!({ "position": position }));
    }

    fn finish_drag(&mut self, hwnd: HWND, target: Option<Segment>) {
        unsafe { KillTimer(hwnd, DRAG) };
        if let Some(drag) = self.drag.take() {
            unsafe { ReleaseCapture() };
            if drag.moved {
                self.snap(hwnd);
            } else if target.is_some() && target == self.pressed {
                match target {
                    Some(Segment::Body) => {
                        unsafe { SetTimer(hwnd, CLICK, GetDoubleClickTime(), None) };
                    }
                    Some(Segment::App) => self.open_main("active-project"),
                    Some(Segment::Pet) => self.toggle_shape(),
                    Some(Segment::Panel) => self.panel(),
                    None => {}
                }
            }
        }
        self.pressed = None;
    }

    fn toggle_shape(&mut self) {
        self.request(
            "prefs.patch",
            json!({ "entryMode": if self.pet { "button" } else { "pet" } }),
        );
    }

    fn open_main(&mut self, route: &str) {
        allow_main_focus();
        self.request("main.open", json!({"route":route}));
    }

    fn panel(&mut self) {
        allow_main_focus();
        let pos = self.location();
        self.request(
            "panel.toggle",
            json!({
                "anchorX": if self.left { pos.x + self.width } else { pos.x },
                "anchorY": self.y,
                "dockSide": if self.left { "left" } else { "right" },
                "monitorScale": self.dpi as f64 / 96.0,
            }),
        );
    }

    fn menu(&mut self, hwnd: HWND) {
        unsafe {
            let popup = CreatePopupMenu();
            if popup.is_null() {
                return;
            }
            let shape = if self.pet {
                "关闭桌宠"
            } else {
                "开启桌宠"
            };
            let dnd = if self.dnd {
                "关闭勿扰"
            } else {
                "开启勿扰"
            };
            let dock = if self.free {
                "切换为贴边吸附"
            } else {
                "切换为自由停放"
            };
            for (id, title) in [
                (1, shape),
                (2, dnd),
                (6, dock),
                (3, "浮窗设置"),
                (4, "角色管理"),
                (5, "打开当前项目配置"),
            ] {
                AppendMenuW(popup, MF_STRING, id, wide(title).as_ptr());
            }
            let mut cursor = point(0, 0);
            GetCursorPos(&mut cursor);
            let selected = TrackPopupMenu(
                popup,
                TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                cursor.x,
                cursor.y,
                0,
                hwnd,
                null(),
            );
            DestroyMenu(popup);
            PostMessageW(hwnd, JSON_READY, 0, 0);
            match selected {
                1 => self.toggle_shape(),
                2 => self.request("prefs.patch", json!({ "dnd": !self.dnd })),
                3 => self.open_main("pet-settings"),
                4 => self.open_main("pet-characters"),
                5 => self.open_main("active-project"),
                6 => {
                    self.free = !self.free;
                    self.snap(hwnd);
                }
                _ => {}
            }
        }
    }
}

fn allow_main_focus() {
    if let Ok(pid) = std::env::var("MOON_DESKTOP_PID")
        && let Ok(pid) = pid.parse::<u32>()
    {
        unsafe { AllowSetForegroundWindow(pid) };
    }
}

fn dark_theme() -> bool {
    use windows_sys::Win32::System::Registry::*;
    let mut light = 1u32;
    let mut size = size_of::<u32>() as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize").as_ptr(),
            wide("AppsUseLightTheme").as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut light as *mut u32).cast(),
            &mut size,
        );
    }
    light == 0
}

fn battery_power() -> bool {
    let mut state: SYSTEM_POWER_STATUS = unsafe { zeroed() };
    unsafe {
        GetSystemPowerStatus(&mut state) != 0
            && (state.ACLineStatus == 0 || state.SystemStatusFlag == 1)
    }
}

fn over(dst: &mut [u8], color: [u8; 3], alpha: u8) {
    let a = u16::from(alpha);
    for (index, channel) in color.iter().rev().enumerate() {
        dst[index] =
            ((u16::from(*channel) * a + u16::from(dst[index]) * (255 - a) + 127) / 255) as u8;
    }
    dst[3] = (a + (u16::from(dst[3]) * (255 - a) + 127) / 255) as u8;
}

fn disc(
    dst: &mut [u8],
    x: f64,
    y: f64,
    cx: f64,
    cy: f64,
    radius: f64,
    feather: f64,
    color: [u8; 3],
) {
    let alpha = ((radius - (x - cx).hypot(y - cy)) / feather + 0.5).clamp(0.0, 1.0);
    over(dst, color, (alpha * 255.0).round() as u8);
}

const DIGITS: [[u8; 5]; 10] = [
    [7, 5, 5, 5, 7],
    [2, 6, 2, 2, 7],
    [7, 1, 7, 4, 7],
    [7, 1, 7, 1, 7],
    [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7],
    [7, 4, 7, 5, 7],
    [7, 1, 1, 1, 1],
    [7, 5, 7, 5, 7],
    [7, 5, 7, 1, 7],
];

fn rounded_rect_sd(x: f64, y: f64, cx: f64, cy: f64, hw: f64, hh: f64, r: f64) -> f64 {
    let qx = (x - cx).abs() - (hw - r);
    let qy = (y - cy).abs() - (hh - r);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r
}

fn round_rect_stroke_sd(
    x: f64,
    y: f64,
    cx: f64,
    cy: f64,
    hw: f64,
    hh: f64,
    r: f64,
    half_w: f64,
) -> f64 {
    rounded_rect_sd(x, y, cx, cy, hw, hh, r).abs() - half_w
}

fn stroke(x: f64, y: f64, a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let t = (((x - a.0) * dx + (y - a.1) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
    (x - a.0 - t * dx).hypot(y - a.1 - t * dy)
}

fn badge_pixel(
    dst: &mut [u8],
    x: f64,
    y: f64,
    center: (f64, f64),
    radius: f64,
    edge: f64,
    badge: &str,
) {
    disc(dst, x, y, center.0, center.1, radius, edge, [198, 49, 65]);
    let cell = radius * 0.21;
    let length = badge.len() as f64 * 4.0 - 1.0;
    let bx = (x - (center.0 - length * cell / 2.0)) / cell;
    let by = (y - (center.1 - 2.5 * cell)) / cell;
    if (0.0..length).contains(&bx) && (0.0..5.0).contains(&by) {
        let col = bx as usize;
        let digit = (badge.as_bytes()[col / 4] - b'0') as usize;
        if col % 4 < 3 && DIGITS[digit][by as usize] & (4 >> (col % 4)) != 0 {
            over(dst, [255; 3], 255);
        }
    }
}

fn status_color(mood: &str) -> [u8; 3] {
    match mood {
        "working" => [221, 142, 41],
        "thinking" => [84, 128, 235],
        "attention" | "error" => [224, 79, 81],
        "success" => [51, 173, 112],
        _ => [66, 156, 120],
    }
}

impl Entry {
    fn draw_capsule_pixel(
        &self,
        dst: &mut [u8],
        x: f64,
        y: f64,
        cx: f64,
        cy: f64,
        edge: f64,
        mood: &str,
        badge: &str,
    ) {
        let (top, bottom, ink, rim_col, rim_a, hover_col, hover_a, press_a, shadow_col) =
            if self.dark {
                (
                    [40, 45, 56],
                    [28, 32, 42],
                    [238, 242, 249],
                    [255, 255, 255],
                    38.0,
                    [255, 255, 255],
                    24.0,
                    38.0,
                    [6, 9, 16],
                )
            } else {
                (
                    [255, 255, 255],
                    [246, 248, 252],
                    [30, 41, 59],
                    [15, 23, 42],
                    26.0,
                    [15, 23, 42],
                    16.0,
                    28.0,
                    [15, 23, 42],
                )
            };
        let hw = CAPSULE_W / 2.0;
        let hh = CAPSULE_H / 2.0;
        let d = rounded_rect_sd(x, y, cx, cy, hw, hh, hh);
        // Dual-layer physical elevation shadow: tight contact umbra + wide ambient cast
        let sd_ambient = rounded_rect_sd(x, y - 4.5, cx, cy, hw - 1.0, hh, hh).max(0.0);
        let ambient_a = (if self.dark { 42.0 } else { 22.0 } * (-(sd_ambient * sd_ambient) / 72.0).exp()) as u8;
        if ambient_a > 0 {
            over(dst, shadow_col, ambient_a);
        }
        let sd_contact = rounded_rect_sd(x, y - 1.2, cx, cy, hw, hh, hh).max(0.0);
        let contact_a = (if self.dark { 46.0 } else { 24.0 } * (-(sd_contact * sd_contact) / 6.5).exp()) as u8;
        if contact_a > 0 {
            over(dst, shadow_col, contact_a);
        }
        let fill = (0.5 - d / edge).clamp(0.0, 1.0);
        if fill > 0.0 {
            let t = ((y - (cy - hh)) / CAPSULE_H).clamp(0.0, 1.0);
            over(
                dst,
                lerp_rgb(top, bottom, t),
                (fill * if self.dark { 242.0 } else { 248.0 }) as u8,
            );
            // Crisp 1px outer rim for definition on any wallpaper
            let border = (0.85 - d.abs() / edge).clamp(0.0, 1.0);
            over(dst, rim_col, (border * rim_a) as u8);
            // Smooth top inner specular highlight
            if y < cy {
                let top_fade = ((cy - y) / hh).clamp(0.0, 1.0);
                let shine = (0.7 - (d + edge * 1.05).abs() / edge).clamp(0.0, 1.0);
                over(
                    dst,
                    [255; 3],
                    (shine * top_fade * if self.dark { 48.0 } else { 200.0 } * fill) as u8,
                );
            }
            let third = CAPSULE_W / 3.0;
            // Subtle vertical hairlines between segments when adjacent segments are idle
            let left_sep_active = matches!(self.hovered, Some(Segment::App | Segment::Panel))
                || matches!(self.pressed, Some(Segment::App | Segment::Panel));
            let right_sep_active = matches!(self.hovered, Some(Segment::Panel | Segment::Pet))
                || matches!(self.pressed, Some(Segment::Panel | Segment::Pet));
            let sep_y = (1.0 - ((y - cy).abs() - 5.5) / edge).clamp(0.0, 1.0);
            if sep_y > 0.0 {
                let sep_col = if self.dark { [255, 255, 255] } else { [15, 23, 42] };
                let sep_alpha = if self.dark { 24.0 } else { 18.0 };
                if !left_sep_active {
                    let sep_l = (0.5 - (x - (cx - third * 0.5)).abs() / edge).clamp(0.0, 1.0);
                    if sep_l > 0.0 {
                        over(dst, sep_col, (sep_l * sep_y * sep_alpha) as u8);
                    }
                }
                if !right_sep_active {
                    let sep_r = (0.5 - (x - (cx + third * 0.5)).abs() / edge).clamp(0.0, 1.0);
                    if sep_r > 0.0 {
                        over(dst, sep_col, (sep_r * sep_y * sep_alpha) as u8);
                    }
                }
            }
            let (segment, seg_cx) = if x < cx - third * 0.5 {
                (Segment::App, cx - third)
            } else if x < cx + third * 0.5 {
                (Segment::Panel, cx)
            } else {
                (Segment::Pet, cx + third)
            };
            let pressed = self.pressed == Some(segment);
            let hovered = self.hovered == Some(segment);
            if pressed || hovered {
                let pill_d = rounded_rect_sd(x, y, seg_cx, cy, third * 0.43, hh - 2.5, hh - 2.5);
                let pill_a = (0.5 - pill_d / edge).clamp(0.0, 1.0);
                if pill_a > 0.0 {
                    over(
                        dst,
                        hover_col,
                        (pill_a * if pressed { press_a } else { hover_a }) as u8,
                    );
                }
            }
            let scale = if pressed { 0.90 } else if hovered { 1.04 } else { 1.0 };
            let tx = (x - seg_cx) / scale;
            let ty = (y - cy - if pressed { 0.5 } else { 0.0 }) / scale;
            let alpha = match segment {
                Segment::App => {
                    // Clean crescent moon balanced with other icons
                    let outer = 5.2 - (tx + 0.9).hypot(ty);
                    let inner = (tx - 1.5).hypot(ty + 1.6) - 4.2;
                    let moon = ((outer.min(inner) / edge) + 0.5).clamp(0.0, 1.0);
                    if mood != "idle" {
                        let dot_a =
                            ((2.0 - (tx - 5.0).hypot(ty + 4.1)) / edge + 0.5).clamp(0.0, 1.0);
                        if dot_a > 0.0 {
                            let color = match (self.character.as_ref(), mood) {
                                (Some(character), "working" | "thinking") => character.ring[1],
                                (Some(character), "attention" | "error") => character.ring[2],
                                (Some(character), "idle") => character.ring[0],
                                _ => status_color(mood),
                            };
                            over(dst, color, (dot_a * 245.0) as u8);
                        }
                    }
                    moon
                }
                Segment::Panel => {
                    // Crisp window/panel with sidebar & list lines
                    let frame = -round_rect_stroke_sd(tx, ty, 0.0, 0.0, 5.8, 4.6, 1.4, 0.65);
                    let divider = 0.6 - stroke(tx, ty, (-1.6, -4.0), (-1.6, 4.0));
                    let l1 = 0.6 - stroke(tx, ty, (0.4, -1.6), (3.6, -1.6));
                    let l2 = 0.6 - stroke(tx, ty, (0.4, 1.4), (3.6, 1.4));
                    ((frame.max(divider).max(l1).max(l2) / edge) + 0.5).clamp(0.0, 1.0)
                }
                Segment::Pet => {
                    if self.pet {
                        // Collapse to capsule icon: downward chevron over pill bar
                        let chev = 0.72
                            - stroke(tx, ty, (-3.4, -3.2), (0.0, 0.2)).min(stroke(
                                tx,
                                ty,
                                (0.0, 0.2),
                                (3.4, -3.2),
                            ));
                        let bar = -rounded_rect_sd(tx, ty, 0.0, 3.6, 4.2, 0.9, 0.9);
                        ((chev.max(bar) / edge) + 0.5).clamp(0.0, 1.0)
                    } else {
                        // Expand pet icon: crisp paw
                        let pad = 3.0 - (tx / 1.15).hypot(ty - 1.8);
                        let t1 = 1.35 - (tx + 3.6).hypot(ty + 1.8);
                        let t2 = 1.45 - (tx / 1.0).hypot(ty + 3.4);
                        let t3 = 1.35 - (tx - 3.6).hypot(ty + 1.8);
                        ((pad.max(t1).max(t2).max(t3) / edge) + 0.5).clamp(0.0, 1.0)
                    }
                }
                Segment::Body => 0.0,
            };
            if alpha > 0.0 {
                over(dst, ink, (alpha * 255.0) as u8);
            }
        }
        if self.approvals > 0 && !self.pet {
            badge_pixel(dst, x, y, (cx + hw - 6.0, cy - hh + 3.0), 6.5, edge, badge);
        }
    }

    fn draw_button(&self, mood: &str) -> Vec<u8> {
        let mut pixels = vec![0; (self.width * self.height * 4) as usize];
        let px = BUTTON_CANVAS_W / f64::from(self.width);
        let py = BUTTON_CANVAS_H / f64::from(self.height);
        let edge = (px + py) / 2.0;
        let badge = self.approvals.min(99).to_string();
        for row in 0..self.height {
            for col in 0..self.width {
                let dst = &mut pixels[((row * self.width + col) * 4) as usize..][..4];
                let (x, y) = ((f64::from(col) + 0.5) * px, (f64::from(row) + 0.5) * py);
                self.draw_capsule_pixel(dst, x, y, BUTTON_CANVAS_W / 2.0, BUTTON_CY, edge, mood, &badge);
                for value in dst.iter_mut() {
                    *value = (f64::from(*value) * self.opacity).round() as u8;
                }
            }
        }
        pixels
    }

    fn draw_pet_view(
        &self,
        asset: &Media,
        frame: u32,
        mood: &str,
        character: &Character,
    ) -> Vec<u8> {
        let mut pixels = vec![0; (self.width * self.height * 4) as usize];
        let (lw, lh) = self.logical_dimensions();
        let px = lw / f64::from(self.width);
        let py = lh / f64::from(self.height);
        let edge = (px + py) / 2.0;
        let side = self.pet_logical_side();
        let pet_x0 = (lw - side) / 2.0;
        let show_bar = self.hovered.is_some() || self.pressed.is_some();
        let badge = self.approvals.min(99).to_string();

        let fit = 0.92 / character.width.max(character.height);
        let cw = character.width * fit;
        let ch = character.height * fit;
        let cx = (0.5 - character.anchor.0 * cw).clamp(0.02, 0.98 - cw);
        let cy = (0.90 - character.anchor.1 * ch).clamp(0.02, 0.96 - ch);
        let frame_width = asset.sheet.width() / asset.frames;
        let frame_height = asset.sheet.height();

        for row in 0..self.height {
            for col in 0..self.width {
                let dst = &mut pixels[((row * self.width + col) * 4) as usize..][..4];
                let lx = (f64::from(col) + 0.5) * px;
                let ly = (f64::from(row) + 0.5) * py;

                if ly < side && lx >= pet_x0 && lx <= pet_x0 + side {
                    let nx = (lx - pet_x0) / side;
                    let ny = ly / side;
                    // Soft ambient contact shadow under feet (no ring!)
                    let sd = ((nx - 0.5) / 0.28).hypot((ny - 0.92) / 0.042);
                    let sa = (26.0 * (-sd * sd * 1.4).exp()) as u8;
                    if sa > 0 {
                        over(dst, [12, 16, 24], sa);
                    }
                    if (cx..cx + cw).contains(&nx) && (cy..cy + ch).contains(&ny) {
                        let sx = (((nx - cx) / cw) * f64::from(frame_width)) as u32;
                        let sy = (((ny - cy) / ch) * f64::from(frame_height)) as u32;
                        let [r, g, b, a] = asset
                            .sheet
                            .get_pixel(
                                frame * frame_width + sx.min(frame_width - 1),
                                sy.min(frame_height - 1),
                            )
                            .0;
                        over(dst, [r, g, b], a);
                    }
                    if self.approvals > 0 {
                        badge_pixel(dst, nx, ny, (0.80, 0.18), 0.14, 1.0 / side, &badge);
                    }
                    if dst[3] < ALPHA_HIT && !show_bar {
                        dst.fill(0);
                    }
                }

                if show_bar && ly >= side {
                    self.draw_capsule_pixel(
                        dst,
                        lx,
                        ly - side,
                        lw / 2.0,
                        BAR_CY,
                        edge,
                        mood,
                        &badge,
                    );
                }

                for value in &mut *dst {
                    *value = (f64::from(*value) * self.opacity).round() as u8;
                }
            }
        }
        pixels
    }
}

fn lerp_rgb(a: [u8; 3], b: [u8; 3], t: f64) -> [u8; 3] {
    let t = t.clamp(0.0, 1.0);
    [
        (f64::from(a[0]) + (f64::from(b[0]) - f64::from(a[0])) * t).round() as u8,
        (f64::from(a[1]) + (f64::from(b[1]) - f64::from(a[1])) * t).round() as u8,
        (f64::from(a[2]) + (f64::from(b[2]) - f64::from(a[2])) * t).round() as u8,
    ]
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_DESTROY {
        unsafe { PostQuitMessage(0) };
        return 0;
    }
    if msg == WM_MOUSEACTIVATE {
        return MA_NOACTIVATE as isize;
    }
    if msg == WM_DPICHANGED {
        // SetWindowPos and UpdateLayeredWindow can dispatch this reentrantly.
        unsafe { PostMessageW(hwnd, REPAINT, wparam & 0xffff, 0) };
        return 0;
    }
    ENTRY.with(|slot| {
        let Ok(mut slot) = slot.try_borrow_mut() else {
            return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
        };
        let Some(entry) = slot.as_mut() else {
            return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
        };
        match msg {
            JSON_READY => {
                while let Ok(value) = entry.rx.try_recv() {
                    entry.message(hwnd, value);
                }
            }
            JSON_CLOSED => {
                unsafe { DestroyWindow(hwnd) };
            }
            REPAINT => {
                if wparam > 0 && entry.drag.is_none() && entry.dpi != wparam as u32 {
                    entry.dpi = wparam as u32;
                    entry.rendered = None;
                    entry.tick(hwnd);
                }
            }
            WM_NCHITTEST => {
                let mouse = packed_point(lparam);
                let position = entry.location();
                let x = mouse.x - position.x;
                let y = mouse.y - position.y;
                return if entry.segment_at(x, y).is_some() {
                    HTCLIENT as isize
                } else {
                    HTTRANSPARENT as isize
                };
            }
            WM_LBUTTONDOWN => {
                let mut cursor = point(0, 0);
                unsafe {
                    GetCursorPos(&mut cursor);
                    SetCapture(hwnd);
                    SetTimer(hwnd, DRAG, 16, None);
                }
                entry.pressed = entry.cursor_segment();
                entry.drag = Some(Drag {
                    cursor,
                    origin: point(entry.x, entry.y),
                    moved: false,
                });
                entry.tick(hwnd);
            }
            WM_MOUSEMOVE => {
                let hovered = entry.cursor_segment();
                if entry.hovered != hovered {
                    entry.hovered = hovered;
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    unsafe { TrackMouseEvent(&mut track) };
                    entry.tick(hwnd);
                }
                entry.moved(hwnd);
            }
            WM_MOUSELEAVE => {
                if entry.hovered.is_some() {
                    entry.update_hover_after_leave();
                    entry.tick(hwnd);
                }
            }
            WM_LBUTTONUP => {
                entry.moved(hwnd);
                let p = packed_point(lparam);
                entry.finish_drag(hwnd, entry.segment_at(p.x, p.y));
                entry.tick(hwnd);
            }
            WM_CANCELMODE | WM_CAPTURECHANGED => {
                entry.finish_drag(hwnd, None);
                entry.tick(hwnd);
            }
            WM_LBUTTONDBLCLK => {
                unsafe { KillTimer(hwnd, CLICK) };
                if entry.pet {
                    entry.effect("petted");
                    entry.tick(hwnd);
                }
            }
            WM_SETTINGCHANGE => {
                entry.dark = dark_theme();
                entry.rendered = None;
                entry.tick(hwnd);
            }
            WM_RBUTTONUP => entry.menu(hwnd),
            WM_TIMER if wparam == TICK => {
                if entry.pet && entry.hovered.is_some() && entry.cursor_segment().is_none() {
                    entry.update_hover_after_leave();
                }
                entry.tick(hwnd);
            }
            WM_TIMER if wparam == DRAG => {
                // The no-activate window cannot rely on foreground mouse capture.
                entry.moved(hwnd);
                if unsafe { GetAsyncKeyState(VK_LBUTTON.into()) } >= 0 {
                    entry.finish_drag(hwnd, entry.cursor_segment());
                }
            }
            WM_TIMER if wparam == CLICK => {
                unsafe { KillTimer(hwnd, CLICK) };
                entry.panel();
            }
            _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
        0
    })
}

fn read_line(reader: &mut impl BufRead, line: &mut Vec<u8>) -> io::Result<bool> {
    line.clear();
    loop {
        let bytes = reader.fill_buf()?;
        if bytes.is_empty() {
            return Ok(false);
        }
        let newline = bytes.iter().position(|byte| *byte == b'\n');
        let length = newline.unwrap_or(bytes.len());
        if length + line.len() > MAX_LINE {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "overlay input line too long",
            ));
        }
        line.extend_from_slice(&bytes[..length]);
        reader.consume(length + usize::from(newline.is_some()));
        if newline.is_some() {
            return Ok(true);
        }
    }
}

fn run() -> io::Result<()> {
    let (tx, outbound) = sync_channel::<Value>(32);
    let (inbound, rx) = sync_channel::<Value>(32);
    let root = std::env::current_exe()?
        .parent()
        .ok_or_else(|| io::Error::other("overlay assets directory is unavailable"))?
        .to_path_buf();
    let hwnd = unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let instance = GetModuleHandleW(null());
        let name = wide("MoonPetOverlayV1");
        let mut class: WNDCLASSW = zeroed();
        class.style = CS_DBLCLKS;
        class.lpfnWndProc = Some(wnd_proc);
        class.hInstance = instance;
        class.hCursor = LoadCursorW(null_mut(), IDC_HAND);
        class.lpszClassName = name.as_ptr();
        if RegisterClassW(&class) == 0 {
            return Err(io::Error::last_os_error());
        }
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            name.as_ptr(),
            wide("Moon 桌面浮窗").as_ptr(),
            WS_POPUP,
            0,
            0,
            1,
            1,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return Err(io::Error::last_os_error());
        }
        hwnd
    };
    let target = hwnd as usize;
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut line = Vec::new();
        loop {
            match read_line(&mut input, &mut line) {
                Ok(true) => {
                    if let Ok(message) = serde_json::from_slice::<Value>(&line) {
                        if inbound.send(message).is_err() {
                            return;
                        }
                        unsafe { PostMessageW(target as HWND, JSON_READY, 0, 0) };
                    } else {
                        eprintln!("Invalid overlay NDJSON payload.");
                        break;
                    }
                }
                Ok(false) => break,
                Err(error) => {
                    eprintln!("{error}");
                    break;
                }
            }
        }
        unsafe { PostMessageW(target as HWND, JSON_CLOSED, 0, 0) };
    });
    std::thread::spawn(move || {
        let mut output = io::stdout().lock();
        while let Ok(message) = outbound.recv() {
            if writeln!(output, "{message}")
                .and_then(|()| output.flush())
                .is_err()
            {
                unsafe { PostMessageW(target as HWND, JSON_CLOSED, 0, 0) };
                break;
            }
        }
    });
    tx.try_send(json!({
        "type": "hello", "protocolVersion": 1, "client": "pet-overlay-native", "pid": std::process::id(),
    })).map_err(io::Error::other)?;
    ENTRY.with(|slot| {
        slot.replace(Some(Entry {
            tx,
            rx,
            roots: std::iter::once(root.join("characters"))
                .chain(std::env::args_os().nth(1).map(PathBuf::from))
                .collect(),
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            dpi: 96,
            left: false,
            free: true,
            position: Value::Null,
            pixels: Vec::new(),
            drag: None,
            pet: false,
            size: 104,
            opacity: 1.0,
            avoid_fullscreen: true,
            power_mode: "auto".into(),
            dnd: false,
            mute_sounds: false,
            hovered: None,
            pressed: None,
            panel_open: false,
            dark: dark_theme(),
            hidden: true,
            started: false,
            welcome: false,
            last_seq: 0,
            prefs_seq: 0,
            character_seq: 0,
            waiting_snapshot: false,
            req: 0,
            phase: "idle".into(),
            approvals: 0,
            character: None,
            prepared: None,
            variation: 0,
            effect: None,
            effect_started: Instant::now(),
            rendered: None,
            last_events: Default::default(),
        }))
    });
    unsafe {
        let mut message: MSG = zeroed();
        loop {
            match GetMessageW(&mut message, null_mut(), 0, 0) {
                -1 => return Err(io::Error::last_os_error()),
                0 => return Ok(()),
                _ => {
                    TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
            }
        }
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("Moon desktop overlay: {error}");
        std::process::exit(1);
    }
}
