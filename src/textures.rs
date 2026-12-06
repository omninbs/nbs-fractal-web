//! 从本机 Minecraft 客户端 jar 里读取方块纹理。
//!
//! 解析链路与原版一致：`blockstates` → `models`（含 parent 继承）→ `textures`；
//! 解析不到时按同名纹理兜底。只在请求时读取用到的方块，不预加载全部纹理。

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use axum::extract::Query;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::Value;
use zip::ZipArchive;

/// 纹理键的优先级：整块 → 顶面 → 侧面 → 端面 → 其它
const TEXTURE_KEYS: &[&str] = &[
    "all", "top", "side", "end", "front", "back", "bottom", "texture", "particle", "cross",
    "torch", "lit",
];

static LIBRARY: OnceLock<Mutex<Option<TextureLibrary>>> = OnceLock::new();

/// 查询方块纹理；首次调用时定位并打开客户端 jar。
pub fn texture_png(block: &str) -> Option<Vec<u8>> {
    let mutex = LIBRARY.get_or_init(|| Mutex::new(None));
    let mut guard = mutex.lock().ok()?;
    if guard.is_none() {
        *guard = TextureLibrary::discover();
    }
    guard.as_mut()?.texture(block)
}

/// 供 `/api/texture` 使用的 handler。
pub async fn texture_handler(Query(params): Query<HashMap<String, String>>) -> Response {
    let Some(block) = params.get("block").cloned() else {
        return (StatusCode::BAD_REQUEST, "missing block").into_response();
    };
    match tokio::task::spawn_blocking(move || texture_png(&block)).await {
        Ok(Some(png)) => (
            [
                (header::CONTENT_TYPE, "image/png"),
                (header::CACHE_CONTROL, "public, max-age=86400"),
            ],
            png,
        )
            .into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "texture not found").into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "texture lookup failed").into_response(),
    }
}

struct TextureLibrary {
    archive: ZipArchive<File>,
    cache: HashMap<String, Option<Vec<u8>>>,
    models: HashMap<String, HashMap<String, String>>,
}

impl TextureLibrary {
    fn discover() -> Option<Self> {
        let mut jars: Vec<(String, PathBuf, u64)> = Vec::new();
        for root in candidate_roots() {
            let versions = root.join("versions");
            let Ok(entries) = std::fs::read_dir(&versions) else {
                continue;
            };
            for entry in entries.flatten() {
                let folder = entry.path();
                if !folder.is_dir() {
                    continue;
                }
                let Some(name) = folder.file_name().map(|n| n.to_string_lossy().to_string())
                else {
                    continue;
                };
                let Ok(files) = std::fs::read_dir(&folder) else {
                    continue;
                };
                for file in files.flatten() {
                    let path = file.path();
                    if path.extension().is_some_and(|ext| ext == "jar") {
                        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
                        jars.push((name.clone(), path, size));
                    }
                }
            }
        }
        // 优先 1.21.11（项目目标版本），否则取体积最大的客户端
        jars.sort_by(|a, b| {
            let prefer_a = a.0.contains("1.21.11");
            let prefer_b = b.0.contains("1.21.11");
            prefer_b.cmp(&prefer_a).then(b.2.cmp(&a.2))
        });
        for (version, path, _) in jars {
            let Ok(file) = File::open(&path) else { continue };
            let Ok(mut archive) = ZipArchive::new(file) else {
                continue;
            };
            if archive
                .by_name("assets/minecraft/textures/block/note_block.png")
                .is_ok()
            {
                tracing::info!(
                    version = %version,
                    jar = %path.display(),
                    "minecraft textures loaded"
                );
                return Some(Self {
                    archive,
                    cache: HashMap::new(),
                    models: HashMap::new(),
                });
            }
        }
        tracing::warn!("no minecraft client jar with block textures found");
        None
    }

    fn texture(&mut self, block: &str) -> Option<Vec<u8>> {
        let name = block_name(block);
        if name.is_empty() {
            return None;
        }
        if let Some(cached) = self.cache.get(&name) {
            return cached.clone();
        }
        let png = self.lookup(&name);
        self.cache.insert(name, png.clone());
        png
    }

    fn lookup(&mut self, name: &str) -> Option<Vec<u8>> {
        let mut candidates = Vec::new();
        if let Some(model) = self.first_model(name) {
            if let Some(textures) = self.model_textures(&model, 0) {
                if let Some(reference) = pick_texture(&textures) {
                    candidates.push(texture_path(&reference));
                }
            }
        }
        candidates.extend(name_candidates(name));
        for path in candidates.into_iter().flatten() {
            if let Some(bytes) = self.read(&path) {
                return Some(bytes);
            }
        }
        None
    }

    fn first_model(&mut self, name: &str) -> Option<String> {
        if let Some(data) = self.read_json(&format!("assets/minecraft/blockstates/{name}.json")) {
            if let Some(variants) = data.get("variants").and_then(|v| v.as_object()) {
                for value in variants.values() {
                    if let Some(reference) = model_ref(value) {
                        return Some(reference);
                    }
                }
            }
            if let Some(parts) = data.get("multipart").and_then(|v| v.as_array()) {
                for part in parts {
                    if let Some(reference) = part.get("apply").and_then(model_ref) {
                        return Some(reference);
                    }
                }
            }
        }
        Some(format!("minecraft:block/{name}"))
    }

    fn model_textures(&mut self, model: &str, depth: usize) -> Option<HashMap<String, String>> {
        if depth > 8 {
            return None;
        }
        let path = normalize_ref(model, "models")?;
        if let Some(cached) = self.models.get(&path) {
            return Some(cached.clone());
        }
        let data = self.read_json(&format!("assets/minecraft/{path}.json"))?;
        let mut textures = HashMap::new();
        if let Some(parent) = data.get("parent").and_then(|v| v.as_str()) {
            let parent = if parent.starts_with("builtin/") {
                if matches!(parent, "builtin/generated" | "builtin/generated_item") {
                    model
                } else {
                    ""
                }
            } else {
                parent
            };
            if !parent.is_empty() {
                if let Some(inherited) = self.model_textures(parent, depth + 1) {
                    textures.extend(inherited);
                }
            }
        }
        if let Some(own) = data.get("textures").and_then(|v| v.as_object()) {
            for (key, value) in own {
                if let Some(texture) = value.as_str() {
                    textures.insert(key.clone(), texture.to_string());
                }
            }
        }
        self.models.insert(path, textures.clone());
        Some(textures)
    }

    fn read(&mut self, path: &str) -> Option<Vec<u8>> {
        let mut file = self.archive.by_name(path).ok()?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).ok()?;
        Some(bytes)
    }

    fn read_json(&mut self, path: &str) -> Option<Value> {
        let bytes = self.read(path)?;
        serde_json::from_slice(&bytes).ok()
    }
}

fn candidate_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["NBSP_MC_DIR", "MINECRAFT_DIR"] {
        if let Some(value) = std::env::var_os(key) {
            roots.push(PathBuf::from(value));
        }
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        roots.push(PathBuf::from(appdata).join(".minecraft"));
    }
    roots.push(PathBuf::from(r"D:\MC游戏目录\MC"));
    roots.dedup();
    roots
}

/// `minecraft:note_block[note=3]` → `note_block`
fn block_name(block: &str) -> String {
    let raw = block.split('[').next().unwrap_or(block);
    let raw = raw.split(':').next_back().unwrap_or(raw);
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect::<String>()
        .to_ascii_lowercase()
}

fn model_ref(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Array(items) => items.first().and_then(model_ref),
        Value::Object(map) => map.get("model").and_then(model_ref),
        _ => None,
    }
}

/// 把 `minecraft:block/x` 之类的引用规范成 `models/x` / `textures/x`。
fn normalize_ref(reference: &str, folder: &str) -> Option<String> {
    let mut text = reference.trim().replace('\\', "/");
    if let Some((namespace, rest)) = text.split_once(':') {
        if namespace != "minecraft" {
            return None;
        }
        text = rest.to_string();
    }
    let text = text.trim_start_matches('/');
    if text.is_empty() || text.split('/').any(|part| part == "..") {
        return None;
    }
    let prefix = format!("{folder}/");
    let path = text.strip_prefix(prefix.as_str()).unwrap_or(text);
    if !path
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/' | '.'))
    {
        return None;
    }
    Some(format!("{folder}/{path}"))
}

fn texture_path(reference: &str) -> Option<String> {
    let path = normalize_ref(reference, "textures")?;
    Some(format!("assets/minecraft/{path}.png"))
}

fn pick_texture(textures: &HashMap<String, String>) -> Option<String> {
    fn resolve(textures: &HashMap<String, String>, value: &str, depth: usize) -> Option<String> {
        if depth > 6 {
            return None;
        }
        if let Some(key) = value.strip_prefix('#') {
            return resolve(textures, textures.get(key)?, depth + 1);
        }
        Some(value.to_string())
    }
    for key in TEXTURE_KEYS {
        if let Some(value) = textures.get(*key) {
            if let Some(resolved) = resolve(textures, value, 0) {
                return Some(resolved);
            }
        }
    }
    textures
        .values()
        .find_map(|value| resolve(textures, value, 0))
}

fn name_candidates(name: &str) -> Vec<Option<String>> {
    fn texture(name: &str) -> Option<String> {
        Some(format!("assets/minecraft/textures/block/{name}.png"))
    }
    let mut names: Vec<&str> = Vec::new();
    for alias in aliases(name) {
        names.push(alias);
    }
    names.push(name);
    let mut candidates: Vec<Option<String>> = names.into_iter().map(texture).collect();
    candidates.push(Some(format!("assets/minecraft/textures/item/{name}.png")));
    for suffix in ["_front", "_side", "_top", "_end", "_back", "_still"] {
        candidates.push(texture(&format!("{name}{suffix}")));
    }
    for suffix in ["_button", "_pressure_plate"] {
        if let Some(material) = name.strip_suffix(suffix) {
            let wood = [
                "oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry",
                "bamboo", "crimson", "warped", "pale_oak",
            ];
            let base = if wood.contains(&material) {
                format!("{material}_planks")
            } else {
                material.to_string()
            };
            candidates.push(texture(&base));
        }
    }
    candidates
}

/// 方块名与纹理名对不上的特殊情况。
fn aliases(name: &str) -> &'static [&'static str] {
    match name {
        "redstone_wire" => &["redstone_dust_line0", "redstone_dust_dot"],
        "redstone_torch" => &["redstone_torch_on", "redstone_torch"],
        "wall_torch" => &["torch"],
        "soul_wall_torch" => &["soul_torch"],
        "powered_rail" => &["powered_rail_on", "powered_rail"],
        "rail" => &["rail_normal", "rail"],
        "redstone_lamp" => &["redstone_lamp_on", "redstone_lamp"],
        "command_block" => &["command_block", "command_block_front", "command_block_side"],
        "chain_command_block" => &[
            "chain_command_block",
            "chain_command_block_front",
            "chain_command_block_side",
        ],
        "repeating_command_block" => &[
            "repeating_command_block",
            "repeating_command_block_front",
            "repeating_command_block_side",
        ],
        "grass_block" => &["grass_block_top", "grass_block_side"],
        "mycelium" => &["mycelium_top", "mycelium_side"],
        "podzol" => &["podzol_top", "podzol_side"],
        "crafting_table" => &[
            "crafting_table_top",
            "crafting_table_front",
            "crafting_table_side",
        ],
        "furnace" => &["furnace_front", "furnace_side", "furnace_top"],
        "carved_pumpkin" => &["carved_pumpkin", "pumpkin_top", "pumpkin_side"],
        "jack_o_lantern" => &["jack_o_lantern", "pumpkin_top", "pumpkin_side"],
        "note_block" => &["note_block", "noteblock"],
        "jukebox" => &["jukebox_top", "jukebox_side"],
        "observer" => &["observer_front", "observer_side", "observer_top"],
        "piston" => &["piston_top", "piston_side"],
        "sticky_piston" => &["piston_top_sticky", "piston_side"],
        "dispenser" => &["dispenser_front", "dispenser_side", "dispenser_top"],
        "dropper" => &["dropper_front", "dropper_side", "dropper_top"],
        "hopper" => &["hopper_outside", "hopper_top"],
        _ => &[],
    }
}
