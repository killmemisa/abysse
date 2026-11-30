fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        // The registered uninstall launcher must observe the caller before Windows prompts for elevation.
        println!("cargo:rustc-link-arg-bin=abysse-service-install=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-bin=abysse-service-install=/MANIFESTUAC:level='asInvoker' uiAccess='false'");
    }
}
