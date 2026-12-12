use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request, Response};

/// Reads a whole file and returns its raw bytes (no JSON/base64 round trip).
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("Impossibile leggere {path}: {e}"))
}

/// Writes the raw request body to the path given in the `x-path` header
/// (percent-encoded). Writes to a temp file first, then renames, so a failed
/// save never leaves a half-written PDF in place of the original.
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Corpo della richiesta non valido".into());
    };
    let header = request
        .headers()
        .get("x-path")
        .ok_or("Percorso mancante")?
        .to_str()
        .map_err(|e| e.to_string())?;
    let path = PathBuf::from(
        percent_encoding::percent_decode_str(header)
            .decode_utf8()
            .map_err(|e| e.to_string())?
            .into_owned(),
    );
    let mut tmp = path.clone().into_os_string();
    tmp.push(".cartigliopdf-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, data).map_err(|e| format!("Scrittura non riuscita: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Impossibile salvare {}: {e}", path.display())
    })
}

/// The PDF passed on the command line ("Apri con…" / drag onto the exe), if any.
#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| a.to_lowercase().ends_with(".pdf") && std::path::Path::new(a).is_file())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_file, write_file, initial_file])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
