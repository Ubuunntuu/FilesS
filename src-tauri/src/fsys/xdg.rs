//! XDG user directories (Desktop, Downloads, …) for the default sidebar.

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserDirs {
    pub home: String,
    pub desktop: Option<String>,
    pub downloads: Option<String>,
    pub documents: Option<String>,
    pub pictures: Option<String>,
    pub videos: Option<String>,
    pub music: Option<String>,
}

fn s(p: Option<std::path::PathBuf>) -> Option<String> {
    p.filter(|p| p.is_dir()).map(|p| p.to_string_lossy().into_owned())
}

pub fn user_dirs() -> UserDirs {
    UserDirs {
        home: super::paths::home().to_string_lossy().into_owned(),
        desktop: s(dirs::desktop_dir()),
        downloads: s(dirs::download_dir()),
        documents: s(dirs::document_dir()),
        pictures: s(dirs::picture_dir()),
        videos: s(dirs::video_dir()),
        music: s(dirs::audio_dir()),
    }
}
