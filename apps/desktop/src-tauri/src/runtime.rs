use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The Brain runtime started by the installed desktop app. An already-running
/// runtime (for example one started manually by a developer) is reused and is
/// not killed on exit.
pub struct RuntimeManager {
    child: Mutex<Option<Child>>,
}

impl RuntimeManager {
    pub fn start(app: &AppHandle) -> Self {
        if port_open() {
            return Self { child: Mutex::new(None) };
        }
        let child = spawn_runtime(app);
        Self { child: Mutex::new(child) }
    }

    pub fn stop(&self) {
        if let Ok(mut slot) = self.child.lock() {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn port_open() -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], 8790));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

/// Open the installed folder that contains the Buddy mod jar. This is a user
/// action from Settings; it never copies the jar into a game instance.
#[tauri::command]
pub fn open_mod_folder(app: AppHandle) -> Result<String, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("resource dir unavailable: {e}"))?;
    let folder = clean_path(&resource_dir.join("resources"));
    if !folder.is_dir() {
        return Err(format!("模组文件夹不存在：{}", folder.display()));
    }
    #[cfg(windows)]
    {
        Command::new("explorer")
            .arg(&folder)
            .spawn()
            .map_err(|e| format!("cannot open Explorer: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        return Err("open_mod_folder is currently Windows-only".to_string());
    }
    Ok(folder.display().to_string())
}

fn spawn_runtime(app: &AppHandle) -> Option<Child> {
    let resource_dir = app.path().resource_dir().ok()?;
    let base = clean_path(&resource_dir.join("resources"));
    let node = clean_path(&base.join("node.exe"));
    let runtime = clean_path(&base.join("runtime"));
    let entry = clean_path(&runtime.join("src").join("main.ts"));
    if !node.is_file() || !entry.is_file() {
        return None;
    }

    let mut command = Command::new(&node);
    command
        .arg(&entry)
        .arg("--port")
        .arg("8790")
        .current_dir(&runtime)
        .env("BUDDY_PARENT_PID", std::process::id().to_string());

    let log = std::env::temp_dir().join("buddy-runtime-spawn.log");
    let _ = std::fs::write(
        &log,
        format!(
            "node={}\nentry={}\nruntime={}\n",
            node.display(),
            entry.display(),
            runtime.display()
        ),
    );

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command.spawn().ok()
}

/// Tauri can return Windows verbatim paths (`\\?\C:\...`). Node 24 treats
/// the verbatim prefix as a broken script path, so strip it before spawning.
fn clean_path(path: &PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(stripped) = text.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.clone()
    }
}
