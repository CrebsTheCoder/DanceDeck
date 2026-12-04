fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../assets/backend.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let mut resource = winres::WindowsResource::new();
    resource
        .set_icon("../../assets/backend.ico")
        .set("FileDescription", "Dance Deck backend")
        .set("ProductName", "Dance Deck");
    resource
        .compile()
        .expect("could not embed the Dance Deck icon in the backend");
}
