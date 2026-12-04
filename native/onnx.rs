use anyhow::{Context, Result, anyhow, bail, ensure};
use half::f16;
pub use ort::session::Session;
use ort::{
    AsPointer,
    environment::Environment,
    ep::{self, ArbitrarilyConfigurableExecutionProvider, webgpu::BufferCacheMode},
    logging::LogLevel,
    value::TensorRef,
};
use std::{fmt::Display, path::Path, sync::OnceLock};

struct Runtime {
    environment: Environment,
    direct_ml: Option<libloading::Library>,
    dx_compiler: Option<libloading::Library>,
}

static RUNTIME: OnceLock<std::result::Result<Runtime, String>> = OnceLock::new();

fn result<T>(value: std::result::Result<T, impl Display>) -> Result<T> {
    value.map_err(|error| anyhow!("{error}"))
}

fn load_runtime(path: &Path) -> Result<Runtime> {
    let directory = path.parent().context("The ONNX Runtime path is invalid.")?;
    // Load the packaged GPU DLLs before ONNX Runtime resolves them by name.
    // Windows can otherwise select its system DirectML.dll.
    let direct_ml = unsafe { libloading::Library::new(directory.join("DirectML.dll")) }.ok();
    let dx_compiler = unsafe { libloading::Library::new(directory.join("dxcompiler.dll")) }.ok();
    let environment = ort::init_from(path)?.with_telemetry(false).build()?;
    Ok(Runtime {
        environment,
        direct_ml,
        dx_compiler,
    })
}

pub fn open(runtime: &Path, model: &Path, provider: u32, threads: u32) -> Result<Session> {
    let loaded = RUNTIME
        .get_or_init(|| load_runtime(runtime).map_err(|error| error.to_string()))
        .as_ref()
        .map_err(|error| anyhow!("{error}"))?;
    let mut builder =
        result(Session::builder(&loaded.environment)?.with_log_level(LogLevel::Error))?;
    builder = match provider {
        0 | 1 => {
            ensure!(
                loaded.direct_ml.is_some(),
                "The packaged DirectML runtime could not be loaded."
            );
            builder = result(builder.with_memory_pattern(false))?;
            builder = result(builder.with_parallel_execution(false))?;
            // The runtime ships the stable Win64 DirectML factory export. Use
            // it directly so the Rust binding's provider table layout is irrelevant.
            unsafe {
                let library = libloading::Library::new(runtime)?;
                let append: libloading::Symbol<
                    unsafe extern "system" fn(
                        *mut ort::sys::OrtSessionOptions,
                        i32,
                    ) -> ort::sys::OrtStatusPtr,
                > = library.get(b"OrtSessionOptionsAppendExecutionProvider_DML")?;
                ort::Error::result_from_status(append(builder.ptr_mut(), 1 - provider as i32))?;
            }
            builder
        }
        2 => {
            ensure!(
                loaded.dx_compiler.is_some(),
                "The packaged WebGPU compiler could not be loaded."
            );
            let webgpu = ep::WebGPU::default()
                .with_arbitrary_config("powerPreference", "high-performance")
                .with_storage_buffer_cache_mode(BufferCacheMode::Simple);
            result(builder.with_execution_providers([webgpu.build().error_on_failure()]))?
        }
        3 => result(builder.with_intra_threads(threads.clamp(1, 4) as usize))?,
        _ => bail!("Unsupported ONNX execution provider."),
    };
    Ok(builder.commit_from_file(model)?)
}

pub fn predict(session: &mut Session, size: usize, input: &[f32], mask: &mut [f32]) -> Result<()> {
    let tensor = TensorRef::from_array_view(([1, 3, size, size], input))?;
    let outputs = session.run(ort::inputs![tensor])?;
    let output = outputs
        .values()
        .next()
        .context("The model returned no mask.")?;
    if let Ok((_, values)) = output.try_extract_tensor::<f32>() {
        let values = values
            .get(..mask.len())
            .context("The model returned a short mask.")?;
        mask.copy_from_slice(values);
    } else {
        let (_, values) = output.try_extract_tensor::<f16>()?;
        let values = values
            .get(..mask.len())
            .context("The model returned a short mask.")?;
        for (out, value) in mask.iter_mut().zip(values) {
            *out = value.to_f32();
        }
    }
    Ok(())
}
