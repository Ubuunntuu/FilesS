//! IPC command layer. Each command validates its inputs, runs filesystem work
//! off the main thread, and maps errors to `{ kind, message }` objects.

mod files;
mod system;
mod tools;

use crate::error::{AppError, AppResult};

/// Run blocking work on the blocking thread pool.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::other(format!("Background task failed: {e}")))?
}

pub(crate) fn vpath(p: &str) -> AppResult<std::path::PathBuf> {
    crate::fsys::paths::validate_path(p)
}

pub(crate) fn paths(ps: &[String]) -> AppResult<Vec<std::path::PathBuf>> {
    ps.iter().map(|p| vpath(p)).collect()
}

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        files::list_dir,
        files::resolve_location,
        files::entry_info,
        files::user_dirs,
        files::recent_files,
        files::properties,
        files::set_permissions,
        files::watch_dir,
        files::unwatch_dir,
        files::start_job,
        files::job_pause,
        files::job_cancel,
        files::job_resolve,
        files::job_retry,
        files::jobs_list,
        files::jobs_clear,
        files::create_file,
        files::create_folder,
        files::rename_path,
        files::create_symlink,
        files::batch_rename,
        files::undo,
        files::redo,
        files::undo_state,
        files::trash_list,
        files::trash_restore,
        files::trash_purge,
        files::trash_empty,
        files::trash_count,
        tools::search_start,
        tools::task_cancel,
        tools::folder_size,
        tools::distribution,
        tools::checksum,
        tools::find_duplicates,
        tools::compare_files,
        tools::thumbnail,
        tools::text_preview,
        tools::document_text,
        tools::pdf_page,
        tools::image_info,
        tools::cache_info,
        tools::cache_clear,
        tools::cache_prune,
        tools::archive_list,
        tools::archive_support,
        tools::meta_for_dir,
        tools::meta_for_paths,
        tools::set_label,
        tools::set_tag,
        tools::tag_defs,
        tools::upsert_tag,
        tools::delete_tag,
        tools::paths_with,
        system::term_spawn,
        system::term_write,
        system::term_resize,
        system::term_kill,
        system::volumes,
        system::mount_device,
        system::unmount_device,
        system::eject_device,
        system::net_connect,
        system::apps_for_mime,
        system::all_apps,
        system::open_default,
        system::open_with,
        system::set_default_app,
        system::reset_default_app,
        system::open_terminal,
        system::run_custom_action,
        system::load_doc,
        system::save_doc,
        system::new_window,
        system::diagnostics,
        system::set_backend_config,
        system::window_ready,
        system::log_path,
    ]
}
