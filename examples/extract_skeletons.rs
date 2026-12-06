// 从真实 litematic 提取骨架方块：输出 window.LAYOUT_SKELETONS = {...}
// 用法：extract_skeletons compact=path linear=path ...
use litematica::knowledge::mc::BlockState;
use litematica::model::document::Document;
use litematica::task::decompress::gzip_with_limit;

#[derive(Clone, Copy)]
struct SkelBox {
    x: f32,
    y: f32,
    z: f32,
    w: f32,
    h: f32,
    d: f32,
    t: u8,
}

fn prop<'a>(state: &'a BlockState, key: &str) -> Option<&'a str> {
    state.properties.get(key).map(|v| v.as_ref())
}

fn short_name(state: &BlockState) -> &str {
    state.name.strip_prefix("minecraft:").unwrap_or(&state.name)
}

fn is_air(name: &str) -> bool {
    matches!(
        name,
        "air" | "cave_air" | "void_air" | "structure_void" | "light" | "moving_piston"
    )
}

fn torch_box(x: f32, y: f32, z: f32, dx: f32, dz: f32, t: u8, out: &mut Vec<SkelBox>) {
    out.push(SkelBox {
        x: x + dx,
        y,
        z: z + dz,
        w: 0.16,
        h: 0.6,
        d: 0.16,
        t,
    });
}

fn emit(state: &BlockState, x: f32, y: f32, z: f32, out: &mut Vec<SkelBox>) {
    let name = short_name(state);
    let full = |t: u8, out: &mut Vec<SkelBox>| {
        out.push(SkelBox { x, y, z, w: 1.0, h: 1.0, d: 1.0, t });
    };

    match name {
        "note_block" => full(1, out),
        "barrier" => full(7, out),
        "redstone_block" => full(3, out),
        "copper_bulb" | "waxed_copper_bulb" => full(5, out),
        "redstone_lamp" => {
            if prop(state, "lit") == Some("true") {
                full(5, out)
            } else {
                full(0, out)
            }
        }
        "redstone_wire" => {
            // 中心块 + 按连接方向伸出的扁平臂；up 表示沿方块侧面爬升
            out.push(SkelBox { x: x + 0.35, y, z: z + 0.35, w: 0.3, h: 0.1, d: 0.3, t: 2 });
            let dirs = [
                ("north", 0.0_f32, -1.0_f32),
                ("south", 0.0, 1.0),
                ("west", -1.0, 0.0),
                ("east", 1.0, 0.0),
            ];
            for (key, dx, dz) in dirs {
                let value = prop(state, key).unwrap_or("none");
                if value == "none" {
                    continue;
                }
                if dz < 0.0 {
                    out.push(SkelBox { x: x + 0.35, y, z, w: 0.3, h: 0.1, d: 0.5, t: 2 });
                } else if dz > 0.0 {
                    out.push(SkelBox { x: x + 0.35, y, z: z + 0.5, w: 0.3, h: 0.1, d: 0.5, t: 2 });
                } else if dx < 0.0 {
                    out.push(SkelBox { x, y, z: z + 0.35, w: 0.5, h: 0.1, d: 0.3, t: 2 });
                } else {
                    out.push(SkelBox { x: x + 0.5, y, z: z + 0.35, w: 0.5, h: 0.1, d: 0.3, t: 2 });
                }
                if value == "up" {
                    // 爬升段：贴在方块边缘的竖直薄片
                    let (rx, rz, rw, rd) = if dz < 0.0 {
                        (x + 0.35, z, 0.3, 0.1)
                    } else if dz > 0.0 {
                        (x + 0.35, z + 0.9, 0.3, 0.1)
                    } else if dx < 0.0 {
                        (x, z + 0.35, 0.1, 0.3)
                    } else {
                        (x + 0.9, z + 0.35, 0.1, 0.3)
                    };
                    out.push(SkelBox { x: rx, y, z: rz, w: rw, h: 0.55, d: rd, t: 2 });
                }
            }
        }
        "repeater" | "comparator" => {
            out.push(SkelBox { x, y, z, w: 1.0, h: 0.1, d: 1.0, t: 3 });
        }
        "redstone_torch" => torch_box(x, y, z, 0.42, 0.42, 4, out),
        "torch" | "soul_torch" => torch_box(x, y, z, 0.42, 0.42, 0, out),
        "wall_torch" | "soul_wall_torch" | "redstone_wall_torch" => {
            let facing = prop(state, "facing").unwrap_or("north");
            let (dx, dz) = match facing {
                "north" => (0.42, 0.15),
                "south" => (0.42, 0.69),
                "west" => (0.15, 0.42),
                _ => (0.69, 0.42),
            };
            let t = if name == "redstone_wall_torch" { 4 } else { 0 };
            torch_box(x, y, z, dx, dz, t, out);
        }
        _ if name.contains("glass") => {
            // 玻璃类：完整方块照常渲染，仅透明度交给前端处理
            if name.ends_with("_pane") {
                out.push(SkelBox { x: x + 0.45, y, z, w: 0.1, h: 1.0, d: 1.0, t: 6 });
            } else {
                full(6, out);
            }
        }
        _ if name.ends_with("_slab") => {
            let top = prop(state, "type") == Some("top");
            out.push(SkelBox {
                x,
                y: if top { y + 0.5 } else { y },
                z,
                w: 1.0,
                h: 0.5,
                d: 1.0,
                t: 0,
            });
        }
        _ if name.ends_with("_stairs") => {
            out.push(SkelBox { x, y, z, w: 1.0, h: 0.5, d: 1.0, t: 0 });
            let facing = prop(state, "facing").unwrap_or("north");
            let (ux, uz, uw, ud) = match facing {
                "north" => (x, z, 1.0, 0.5),
                "south" => (x, z + 0.5, 1.0, 0.5),
                "west" => (x, z, 0.5, 1.0),
                _ => (x + 0.5, z, 0.5, 1.0),
            };
            out.push(SkelBox { x: ux, y: y + 0.5, z: uz, w: uw, h: 0.5, d: ud, t: 0 });
        }
        _ if name.ends_with("_fence")
            || name.ends_with("_wall")
            || name.ends_with("_fence_gate") =>
        {
            out.push(SkelBox { x: x + 0.375, y, z: z + 0.375, w: 0.25, h: 1.0, d: 0.25, t: 0 });
        }
        _ if name.ends_with("_pane") => {
            out.push(SkelBox { x: x + 0.45, y, z, w: 0.1, h: 1.0, d: 1.0, t: 0 });
        }
        _ if name.ends_with("_trapdoor") => {
            let top = prop(state, "half") == Some("top");
            out.push(SkelBox {
                x,
                y: if top { y + 0.8125 } else { y },
                z,
                w: 1.0,
                h: 0.1875,
                d: 1.0,
                t: 0,
            });
        }
        _ if name.ends_with("_button") => {
            out.push(SkelBox { x: x + 0.375, y, z: z + 0.375, w: 0.25, h: 0.2, d: 0.25, t: 3 });
        }
        _ if name.ends_with("_lever") => {
            out.push(SkelBox { x: x + 0.375, y, z: z + 0.375, w: 0.25, h: 0.6, d: 0.25, t: 3 });
        }
        _ if name.ends_with("_pressure_plate") => {
            out.push(SkelBox { x, y, z, w: 1.0, h: 0.06, d: 1.0, t: 3 });
        }
        _ if name.ends_with("_carpet") => {
            out.push(SkelBox { x, y, z, w: 1.0, h: 0.06, d: 1.0, t: 0 });
        }
        "daylight_detector" => {
            out.push(SkelBox { x, y, z, w: 1.0, h: 0.375, d: 1.0, t: 3 });
        }
        _ => full(0, out),
    }
}

fn parse(path: &str) -> Document<'static> {
    let raw = std::fs::read(path).expect("read litematic");
    let nbt = gzip_with_limit(&raw, 512 * 1024 * 1024).expect("gunzip");
    // SAFETY 用不上：Document 借用 nbt；这里用 Box::leak 让返回值能跨函数
    let leaked: &'static [u8] = Box::leak(nbt.into_boxed_slice());
    Document::parse(leaked).expect("parse litematic")
}

fn extract(path: &str) -> Vec<SkelBox> {
    let doc = parse(path);
    let mut boxes = Vec::new();
    let mut min = (i32::MAX, i32::MAX, i32::MAX);

    for region in &doc.regions {
        let size = region.size();
        for (index, id) in region.iter_palette_ids().enumerate() {
            let Some(state) = region.palette().states().get(id as usize) else {
                continue;
            };
            if is_air(short_name(state)) {
                continue;
            }
            let Some(local) = size.position_at(index as u64) else {
                continue;
            };
            let (x, y, z) = (
                region.position.x + local.x,
                region.position.y + local.y,
                region.position.z + local.z,
            );
            min.0 = min.0.min(x);
            min.1 = min.1.min(y);
            min.2 = min.2.min(z);
        }
    }
    if min.0 == i32::MAX {
        return boxes;
    }

    for region in &doc.regions {
        let size = region.size();
        for (index, id) in region.iter_palette_ids().enumerate() {
            let Some(state) = region.palette().states().get(id as usize) else {
                continue;
            };
            if is_air(short_name(state)) {
                continue;
            }
            let Some(local) = size.position_at(index as u64) else {
                continue;
            };
            let x = (region.position.x + local.x - min.0) as f32;
            let y = (region.position.y + local.y - min.1) as f32;
            let z = (region.position.z + local.z - min.2) as f32;
            emit(state, x, y, z, &mut boxes);
        }
    }

    // 全部保留：按序列稀疏会让支撑块随机丢失，骨架看起来悬浮。
    // 渲染端对辅助块只画顶面，多边形数量仍可控。
    let mut kept: Vec<SkelBox> = boxes
        .iter()
        .copied()
        .filter(|b| b.t != 7)
        .collect();
    let scaffold: Vec<SkelBox> = boxes.iter().copied().filter(|b| b.t == 7).collect();
    kept.extend(scaffold);

    // 红线/中继器/火把/音符盒都必须有支撑；litematic 里常用 barrier 当隐形支撑，
    // barrier 被过滤后会导致骨架悬浮。这里给保留下来的功能方块补一层灰色支撑块。
    let mut occupied: std::collections::HashSet<(i32, i32, i32)> = kept
        .iter()
        .map(|b| (b.x.floor() as i32, b.y.floor() as i32, b.z.floor() as i32))
        .collect();
    let mut supports = Vec::new();
    for b in &kept {
        if !matches!(b.t, 1 | 2 | 3 | 4 | 5) || b.y < 1.0 {
            continue;
        }
        let cell = (b.x.floor() as i32, b.y.floor() as i32 - 1, b.z.floor() as i32);
        if occupied.contains(&cell) {
            continue;
        }
        supports.push(SkelBox {
            x: cell.0 as f32,
            y: cell.1 as f32,
            z: cell.2 as f32,
            w: 1.0,
            h: 1.0,
            d: 1.0,
            t: 0,
        });
        occupied.insert(cell);
    }
    kept.extend(supports);
    kept
}

fn num(v: f32) -> String {
    if (v - v.round()).abs() < 0.001 {
        format!("{}", v.round() as i32)
    } else {
        format!("{v:.2}")
    }
}

fn main() {
    let mut layouts: Vec<(String, Vec<SkelBox>)> = Vec::new();
    for arg in std::env::args().skip(1) {
        let (name, path) = arg.split_once('=').expect("name=path");
        let boxes = extract(path);
        eprintln!("{name}: {} boxes", boxes.len());
        layouts.push((name.to_string(), boxes));
    }

    let mut out = String::from("window.LAYOUT_SKELETONS = {\n");
    for (name, boxes) in &layouts {
        out.push_str(&format!("  {name}: [\n"));
        for b in boxes {
            out.push_str(&format!(
                "    [{},{},{},{},{},{},{}],\n",
                num(b.x),
                num(b.y),
                num(b.z),
                num(b.w),
                num(b.d),
                num(b.h),
                b.t
            ));
        }
        out.push_str("  ],\n");
    }
    out.push_str("};\n");
    print!("{out}");
}
