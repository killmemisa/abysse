fn main() {
    println!("cargo:rerun-if-changed=assets/setup-ui.rc");
    println!("cargo:rerun-if-changed=assets/setup-ui.manifest");
    println!("cargo:rerun-if-changed=assets/setup-ui.ico");
    embed_resource::compile("assets/setup-ui.rc", embed_resource::NONE)
        .manifest_required()
        .unwrap();
    // The window runs from a temporary folder: system DLLs come from System32 only.
    println!("cargo:rustc-link-arg=/DEPENDENTLOADFLAG:0x800");
}
