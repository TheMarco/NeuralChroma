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
    tauri_build::build()
}
