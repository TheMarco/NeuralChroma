fn main() {
    // Keep the generated context and the build helper on the same identity,
    // including direct cargo builds that do not run the Tauri CLI.
    if cfg!(feature = "workday") {
        let config = include_str!("tauri.workday.conf.json")
            .lines()
            .collect::<String>();
        std::env::set_var("TAURI_CONFIG", &config);
        println!("cargo:rustc-env=TAURI_CONFIG={config}");
        println!("cargo:rerun-if-changed=tauri.workday.conf.json");
    }
    let config = if cfg!(feature = "workday") {
        include_str!("tauri.workday.conf.json")
    } else {
        include_str!("tauri.conf.json")
    };
    let manifest: serde_json::Value = serde_json::from_str(config).expect("desktop configuration");
    let version = manifest["version"].as_str().expect("desktop version");
    if cfg!(feature = "workday") {
        assert_eq!(
            version,
            env!("CARGO_PKG_VERSION"),
            "Workday version mismatch"
        );
    }
    println!("cargo:rustc-env=NC_APP_VERSION={version}");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
