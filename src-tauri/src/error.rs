//! Application error type. Every error crossing the IPC boundary is converted
//! into a human-readable message plus a machine-readable `kind`.

use serde::{Serialize, Serializer};
use std::io;
use std::path::Path;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{message}")]
    Io { kind: &'static str, message: String },
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("Operation cancelled")]
    Cancelled,
    #[error("{0}")]
    Other(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn kind(&self) -> &'static str {
        match self {
            AppError::Io { kind, .. } => kind,
            AppError::Invalid(_) => "invalid",
            AppError::Unsupported(_) => "unsupported",
            AppError::Cancelled => "cancelled",
            AppError::Other(_) => "other",
        }
    }

    /// Wrap an I/O error with the path it concerns, producing a friendly message.
    pub fn io(err: io::Error, path: &Path) -> Self {
        let p = path.display();
        let (kind, message) = match err.kind() {
            io::ErrorKind::NotFound => ("not_found", format!("“{p}” does not exist")),
            io::ErrorKind::PermissionDenied => ("permission", format!("Permission denied for “{p}”")),
            io::ErrorKind::AlreadyExists => ("exists", format!("“{p}” already exists")),
            io::ErrorKind::InvalidInput | io::ErrorKind::InvalidFilename => ("invalid", format!("Invalid path “{p}”")),
            io::ErrorKind::StorageFull => ("no_space", format!("Not enough space to write “{p}”")),
            io::ErrorKind::ReadOnlyFilesystem => ("read_only", format!("“{p}” is on a read-only filesystem")),
            io::ErrorKind::DirectoryNotEmpty => ("not_empty", format!("Directory “{p}” is not empty")),
            io::ErrorKind::NotADirectory => ("not_dir", format!("“{p}” is not a folder")),
            io::ErrorKind::IsADirectory => ("is_dir", format!("“{p}” is a folder")),
            io::ErrorKind::CrossesDevices => ("cross_device", format!("“{p}” is on another device")),
            _ => ("io", format!("{err} (“{p}”)")),
        };
        AppError::Io { kind, message }
    }

    pub fn invalid(msg: impl Into<String>) -> Self {
        AppError::Invalid(msg.into())
    }
    pub fn other(msg: impl Into<String>) -> Self {
        AppError::Other(msg.into())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("AppError", 2)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

/// Extension to attach a path to io results.
pub trait IoContext<T> {
    fn at(self, path: &Path) -> AppResult<T>;
}

impl<T> IoContext<T> for io::Result<T> {
    fn at(self, path: &Path) -> AppResult<T> {
        self.map_err(|e| AppError::io(e, path))
    }
}
