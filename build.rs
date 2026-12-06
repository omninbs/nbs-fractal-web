// assets/ 通过 include_dir! 编译期内嵌，Cargo 不会自动跟踪这些文件；
// 显式声明依赖，改动前端后 cargo build 才会重新生成二进制。
fn main() {
    println!("cargo:rerun-if-changed=assets");
}
