mod onboarding;
mod runtime;

use runtime::RuntimeManager;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            runtime::open_mod_folder,
            onboarding::onboarding_state,
            onboarding::mark_onboarding
        ])
        .setup(|app| {
            app.manage(RuntimeManager::start(&app.handle()));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Buddy")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<RuntimeManager>().stop();
            }
        });
}
