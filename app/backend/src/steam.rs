use anyhow::{Context, Result, bail};
use libloading::{Library, Symbol};
use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString, c_char, c_void},
    path::Path,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const APP: u32 = 3474900;
const DLL: &str = r"C:\Program Files (x86)\Steam\steamapps\common\AnimaEngine\steam_api64.dll";
const TIMEOUT: Duration = Duration::from_secs(600);
const POLL: Duration = Duration::from_millis(300);
const INSTALLED: u32 = 4;
const PENDING: u32 = 8 | 16 | 32;
const CREATE_RESULT: i32 = 3403;
const SUBMIT_RESULT: i32 = 3404;
type Interface = *mut c_void;
type Setter = unsafe extern "C" fn(Interface, u64, *const c_char) -> bool;
static CLIENT: Mutex<Option<Steam>> = Mutex::new(None);
static STOPPING: AtomicBool = AtomicBool::new(false);

struct Steam {
    library: Library,
    ugc: usize,
}

// Workshop callbacks on Win64 use eight-byte packing.
#[repr(C, align(8))]
struct Callback([u8; 24]);

impl Callback {
    fn result(&self) -> i32 {
        i32::from_le_bytes(self.0[..4].try_into().unwrap())
    }

    fn id(&self) -> u64 {
        u64::from_le_bytes(self.0[8..16].try_into().unwrap())
    }
}

impl Steam {
    fn new() -> Result<Self> {
        // Hold the library for the lifetime of the UGC interface pointer.
        let library = unsafe { Library::new(Path::new(DLL)) }
            .context("Steam Workshop requires the AnimaEngine Steam installation.")?;
        unsafe {
            let init: Symbol<unsafe extern "C" fn() -> bool> = library.get(b"SteamAPI_Init")?;
            if !init() {
                bail!(
                    "Open Steam and sign into the account that owns AnimaEngine, then try again."
                );
            }
            let ugc: Symbol<unsafe extern "C" fn() -> Interface> =
                library.get(b"SteamAPI_SteamUGC_v015")?;
            let ugc = ugc();
            if ugc.is_null() {
                bail!("Steam Workshop is unavailable. Restart Steam and try again.");
            }
            Ok(Self {
                library,
                ugc: ugc as usize,
            })
        }
    }

    fn ugc(&self) -> Interface {
        self.ugc as Interface
    }

    fn start_download(&self, item: u64) -> Result<()> {
        unsafe {
            let start: Symbol<unsafe extern "C" fn(Interface, u64, bool) -> bool> =
                self.library.get(b"SteamAPI_ISteamUGC_DownloadItem")?;
            if !start(self.ugc(), item, false) {
                bail!(
                    "Steam rejected the download. Check that your account has access to AnimaEngine."
                );
            }
        }
        Ok(())
    }

    fn poll_download(&self, item: u64) -> Result<(u32, Option<String>, String)> {
        unsafe {
            let run: Symbol<unsafe extern "C" fn()> = self.library.get(b"SteamAPI_RunCallbacks")?;
            let state: Symbol<unsafe extern "C" fn(Interface, u64) -> u32> =
                self.library.get(b"SteamAPI_ISteamUGC_GetItemState")?;
            let info: Symbol<
                unsafe extern "C" fn(Interface, u64, *mut u64, *mut c_char, u32, *mut u32) -> bool,
            > = self.library.get(b"SteamAPI_ISteamUGC_GetItemInstallInfo")?;
            let progress: Symbol<unsafe extern "C" fn(Interface, u64, *mut u64, *mut u64) -> bool> =
                self.library
                    .get(b"SteamAPI_ISteamUGC_GetItemDownloadInfo")?;
            run();
            let state = state(self.ugc(), item);
            if state & INSTALLED != 0 && state & PENDING == 0 {
                let (mut size, mut stamp) = (0, 0);
                let mut path = [0u8; 4096];
                if info(
                    self.ugc(),
                    item,
                    &mut size,
                    path.as_mut_ptr().cast(),
                    path.len() as u32,
                    &mut stamp,
                ) {
                    let folder = CStr::from_bytes_until_nul(&path)?.to_str()?;
                    if !folder.is_empty() {
                        return Ok((state, Some(folder.to_owned()), String::new()));
                    }
                }
            }
            let (mut received, mut total) = (0, 0);
            let message = if progress(self.ugc(), item, &mut received, &mut total) && total > 0 {
                let percent = (received as u128 * 100 / total as u128).min(100);
                format!(
                    "Downloading {percent}% · {:.1} / {:.1} MB",
                    received as f64 / 1048576.0,
                    total as f64 / 1048576.0
                )
            } else {
                "Downloading with Steam…".to_owned()
            };
            Ok((state, None, message))
        }
    }

    fn create(&self) -> Result<u64> {
        unsafe {
            let create: Symbol<unsafe extern "C" fn(Interface, u32, i32) -> u64> =
                self.library.get(b"SteamAPI_ISteamUGC_CreateItem")?;
            Ok(create(self.ugc(), APP, 0))
        }
    }

    fn submit(&self, item: u64, input: &Value) -> Result<u64> {
        unsafe {
            let start: Symbol<unsafe extern "C" fn(Interface, u32, u64) -> u64> =
                self.library.get(b"SteamAPI_ISteamUGC_StartItemUpdate")?;
            let update = start(self.ugc(), APP, item);
            if update == u64::MAX {
                bail!("Steam could not open the Workshop item for upload.");
            }
            for (field, name) in [
                ("title", "SteamAPI_ISteamUGC_SetItemTitle"),
                ("description", "SteamAPI_ISteamUGC_SetItemDescription"),
                ("folder", "SteamAPI_ISteamUGC_SetItemContent"),
                ("preview", "SteamAPI_ISteamUGC_SetItemPreview"),
            ] {
                if let Some(value) = input[field].as_str() {
                    let value = CString::new(value).with_context(|| {
                        format!("The Workshop {field} contains a null character.")
                    })?;
                    let setter: Symbol<Setter> = self.library.get(name.as_bytes())?;
                    if !setter(self.ugc(), update, value.as_ptr()) {
                        bail!("Steam rejected the Workshop field: {field}.");
                    }
                }
            }
            if let Some(visibility) = input["visibility"].as_i64() {
                if !(0..=3).contains(&visibility) {
                    bail!("Choose a visibility setting.");
                }
                let setter: Symbol<unsafe extern "C" fn(Interface, u64, i32) -> bool> =
                    self.library.get(b"SteamAPI_ISteamUGC_SetItemVisibility")?;
                if !setter(self.ugc(), update, visibility as i32) {
                    bail!("Steam rejected the Workshop field: visibility.");
                }
            }
            let submit: Symbol<unsafe extern "C" fn(Interface, u64, *const c_char) -> u64> =
                self.library.get(b"SteamAPI_ISteamUGC_SubmitItemUpdate")?;
            Ok(submit(self.ugc(), update, std::ptr::null()))
        }
    }

    fn poll_callback(&self, call: u64, callback: i32, size: i32) -> Result<Option<Callback>> {
        unsafe {
            let utils: Symbol<unsafe extern "C" fn() -> Interface> =
                self.library.get(b"SteamAPI_SteamUtils_v010")?;
            let utils = utils();
            if utils.is_null() {
                bail!("Steam Workshop is unavailable. Restart Steam and try again.");
            }
            let completed: Symbol<unsafe extern "C" fn(Interface, u64, *mut bool) -> bool> = self
                .library
                .get(b"SteamAPI_ISteamUtils_IsAPICallCompleted")?;
            let read: Symbol<
                unsafe extern "C" fn(Interface, u64, *mut c_void, i32, i32, *mut bool) -> bool,
            > = self.library.get(b"SteamAPI_ISteamUtils_GetAPICallResult")?;
            let mut failed = false;
            if !completed(utils, call, &mut failed) {
                return Ok(None);
            }
            let mut output = Callback([0; 24]);
            if failed
                || !read(
                    utils,
                    call,
                    output.0.as_mut_ptr().cast(),
                    size,
                    callback,
                    &mut failed,
                )
                || failed
            {
                bail!("Steam lost the Workshop request. Check your Steam connection.");
            }
            if output.result() != 1 {
                bail!(
                    "Steam rejected the Workshop request (result {}). Check your Steam account and Workshop permissions.",
                    output.result()
                );
            }
            Ok(Some(output))
        }
    }
}

fn with_steam<T>(operation: impl FnOnce(&Steam) -> Result<T>) -> Result<T> {
    if STOPPING.load(Ordering::Relaxed) {
        bail!("Dance Deck is closing.");
    }
    let mut slot = CLIENT
        .lock()
        .map_err(|_| anyhow::anyhow!("Steam Workshop is unavailable."))?;
    if slot.is_none() {
        *slot = Some(Steam::new()?);
    }
    operation(slot.as_ref().unwrap())
}

fn item_id(id: &str) -> Result<u64> {
    if id.is_empty() || id.len() > 20 || !id.bytes().all(|byte| byte.is_ascii_digit()) {
        bail!("Invalid Workshop item.");
    }
    id.parse().context("Invalid Workshop item.")
}

pub fn download(id: &str, report: impl Fn(&str)) -> Result<String> {
    let item = item_id(id)?;
    with_steam(|steam| steam.start_download(item))?;
    let start = Instant::now();
    let mut last = String::new();
    while !STOPPING.load(Ordering::Relaxed) && start.elapsed() < TIMEOUT {
        let (state, folder, message) = with_steam(|steam| steam.poll_download(item))?;
        if let Some(folder) = folder {
            return Ok(folder);
        }
        if message != last {
            report(&message);
            last = message;
        }
        if start.elapsed() > Duration::from_secs(20) && state & (INSTALLED | PENDING) == 0 {
            bail!(
                "Steam could not download this item. Check Steam is online and your account has app access."
            );
        }
        thread::sleep(POLL);
    }
    bail!("Steam download timed out. Check the Downloads page in Steam and try again.")
}

fn wait_for(call: u64, callback: i32, size: i32) -> Result<Callback> {
    if call == 0 {
        bail!("Steam could not start the Workshop request.");
    }
    let start = Instant::now();
    while !STOPPING.load(Ordering::Relaxed) && start.elapsed() < TIMEOUT {
        if let Some(result) = with_steam(|steam| steam.poll_callback(call, callback, size))? {
            return Ok(result);
        }
        thread::sleep(POLL);
    }
    bail!("Steam timed out. Check your Workshop files in Steam before trying again.")
}

pub fn upload(
    input: &Value,
    id: Option<&str>,
    needs_agreement: bool,
    draft: impl Fn(u64, bool),
) -> Result<Value> {
    let (id, needs_agreement) = match id {
        Some(id) => (item_id(id)?, needs_agreement),
        None => {
            let created = wait_for(with_steam(Steam::create)?, CREATE_RESULT, 24)?;
            let id = created.id();
            let agreement = created.0[16] != 0;
            draft(id, agreement);
            (id, agreement)
        }
    };
    let submitted = wait_for(
        with_steam(|steam| steam.submit(id, input))?,
        SUBMIT_RESULT,
        16,
    )?;
    Ok(json!({ "id": id.to_string(), "needsAgreement": needs_agreement || submitted.0[4] != 0 }))
}

pub fn stop() {
    STOPPING.store(true, Ordering::Relaxed);
}

pub fn shutdown() {
    if let Ok(mut client) = CLIENT.lock()
        && let Some(steam) = client.take()
    {
        unsafe {
            if let Ok(shutdown) = steam
                .library
                .get::<unsafe extern "C" fn()>(b"SteamAPI_Shutdown")
            {
                shutdown();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_the_packed_callback_and_preserves_unsigned_ids() {
        let mut result = Callback([0; 24]);
        result.0[..4].copy_from_slice(&1i32.to_le_bytes());
        result.0[8..16].copy_from_slice(&u64::MAX.to_le_bytes());
        assert_eq!(result.result(), 1);
        assert_eq!(result.id(), u64::MAX);
        assert_eq!(item_id("18446744073709551615").unwrap(), u64::MAX);
        assert!(item_id("18446744073709551616").is_err());
        assert!(item_id("+1").is_err());
    }
}
