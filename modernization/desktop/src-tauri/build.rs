fn main() {
    println!("cargo:rustc-check-cfg=cfg(neural_hub)");
    println!("cargo:rerun-if-env-changed=NEURAL_HUB_SDK");
    if let Some(sdk) = std::env::var_os("NEURAL_HUB_SDK") {
        let sdk = std::path::PathBuf::from(sdk).canonicalize().expect("Neural Hub SDK");
        println!("cargo:rustc-cfg=neural_hub");
        println!("cargo:rustc-env=HUB_BRIDGE={}", sdk.join("bridge.rs").display());
        println!("cargo:rustc-link-search=native={}", sdk.display());
        println!("cargo:rerun-if-changed={}", sdk.display());
    }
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
    let package = env!("CARGO_PKG_VERSION");
    if cfg!(feature = "workday") {
        assert!(
            version.starts_with(&format!("{package}-workday.")),
            "Workday version mismatch"
        );
    } else {
        assert_eq!(version, package, "Release version mismatch");
    }
    let frontend: serde_json::Value =
        serde_json::from_str(include_str!("../package.json")).expect("frontend package");
    assert_eq!(frontend["version"], package, "Frontend version mismatch");
    println!("cargo:rerun-if-changed=../package.json");
    println!("cargo:rustc-env=NC_APP_VERSION={version}");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
