fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let mut resource = winres::WindowsResource::new();
    resource
        .set_icon("../../assets/icon.ico")
        .set("FileDescription", "Dance Deck backend")
        .set("ProductName", "Dance Deck");
    resource
        .compile()
        .expect("could not embed the Dance Deck icon in the backend");
}
