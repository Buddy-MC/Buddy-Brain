use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn onboarding_file(app: &AppHandle) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(|e| format!("home dir unavailable: {e}"))?;
    Ok(home.join(".buddy").join("onboarding.json"))
}

#[tauri::command]
pub fn onboarding_state(app: AppHandle) -> Result<bool, String> {
    let file = onboarding_file(&app)?;
    let text = match fs::read_to_string(&file) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(format!("cannot read {}: {err}", file.display())),
    };
    let value: Value = serde_json::from_str(&text).unwrap_or(json!({}));
    Ok(value.get("done").and_then(Value::as_bool).unwrap_or(false))
}

#[tauri::command]
pub fn mark_onboarding(app: AppHandle, done: bool) -> Result<(), String> {
    let file = onboarding_file(&app)?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
    }
    let body = json!({
        "done": done,
        "updated_at": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    });
    fs::write(&file, format!("{}\n", body))
        .map_err(|e| format!("cannot write {}: {e}", file.display()))
}
