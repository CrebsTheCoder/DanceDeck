use std::time::Duration;
use ureq::{
    Agent,
    tls::{TlsConfig, TlsProvider},
};

pub fn agent(seconds: u64) -> Agent {
    Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .build(),
        )
        .timeout_global(Some(Duration::from_secs(seconds)))
        .timeout_per_read(Some(Duration::from_secs(10)))
        .https_only(true)
        .user_agent("Dance-Deck")
        .build()
        .into()
}
