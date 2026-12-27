// The source catalogue is shared by the CLI and the two host packages.
// Resolve it at build time, without loading a developer profile at runtime.
use std::{env, process::Command};
fn main() {
    use std::hash::{DefaultHasher, Hasher};
    println!("cargo:rerun-if-changed=agent/src");
    println!("cargo:rerun-if-changed=../research/cube");
    println!(
        "cargo:rerun-if-changed=../plugins/kuromimi/skills/cube-plot-style/references/palette.json"
    );
    println!("cargo:rerun-if-changed=agent/Cargo.toml");
    println!("cargo:rerun-if-changed=agent/Cargo.lock");
    println!("cargo:rerun-if-changed=src/wire.rs");
    println!("cargo:rerun-if-changed=src/context_entry.rs");
    println!("cargo:rerun-if-changed=src/blocks.rs");
    let target = "x86_64-unknown-linux-musl";
    let status = Command::new(env::var_os("CARGO").unwrap())
        .current_dir("agent")
        .args(["build", "--locked", "--release", "--target", target])
        .env_remove("CARGO_ENCODED_RUSTFLAGS")
        .env_remove("CARGO_TARGET_DIR")
        .env(
            "RUSTFLAGS",
            format!(
                "-C linker=rust-lld --remap-path-prefix={}=/build --remap-path-prefix={}=/cargo",
                env::current_dir().unwrap().display(),
                env::var("CARGO_HOME").unwrap()
            ),
        )
        .status()
        .expect("build SSH helper");
    assert!(status.success(), "cannot build the Linux helper");
    let path = std::path::PathBuf::from("agent/target")
        .join(target)
        .join("release/kuromimi-agent")
        .canonicalize()
        .unwrap();
    let mut key = DefaultHasher::new();
    key.write(&std::fs::read(&path).unwrap());
    println!("cargo:rustc-env=KM_HELPER={}", path.display());
    println!("cargo:rustc-env=KM_HELPER_TAG={:016x}", key.finish());
    println!("cargo:rerun-if-changed=protocol.json");
}
