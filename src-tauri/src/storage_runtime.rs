//! One lifetime owner per data root, independent of native execution grants.
use std::fs::{File, OpenOptions};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

pub(crate) struct StorageRuntime {
    _ownership: File,
    pub(crate) database_path: PathBuf,
    owner_id: String,
    document_id: Mutex<Option<String>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageContext {
    owner_id: String,
    document_id: String,
    database_url: String,
}

impl StorageRuntime {
    pub(crate) fn acquire(root: &Path) -> std::io::Result<Self> {
        if !root.is_absolute() {
            return Err(std::io::Error::other("An absolute data root is required."));
        }
        std::fs::create_dir_all(root)?;
        // Windows rejects every concurrent open, including another process or
        // logon session. The OS releases the handle after a crash. Do not unlink
        // the file: a replacement name must not split the ownership boundary.
        let ownership = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(root.join("workflow-buttons.runtime.lock"))?;
        let owner_id = format!("native:{}", random_identity()?);
        Ok(Self {
            _ownership: ownership,
            database_path: root.join("core.db"),
            owner_id,
            document_id: Mutex::new(Some(random_identity()?)),
        })
    }

    pub(crate) fn replace_document(
        &self,
        invalidate: impl FnOnce() -> std::io::Result<()>,
    ) -> std::io::Result<()> {
        let mut document = self
            .document_id
            .lock()
            .map_err(|_| std::io::Error::other("Document ownership is unavailable."))?;
        // Do not publish a replacement until pending consent and existing native
        // sessions are invalidated. A failed transition blocks storage startup.
        *document = None;
        invalidate()?;
        *document = Some(random_identity()?);
        Ok(())
    }

    fn context(&self) -> std::result::Result<StorageContext, &'static str> {
        let document_id = self
            .document_id
            .lock()
            .map_err(|_| "Document ownership is unavailable.")?
            .clone()
            .ok_or("Document ownership is unavailable.")?;
        Ok(StorageContext {
            owner_id: self.owner_id.clone(),
            document_id,
            database_url: format!("sqlite:{}", self.database_path.to_string_lossy()),
        })
    }
}

fn random_identity() -> std::io::Result<String> {
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random)
        .map_err(|_| std::io::Error::other("Runtime identity is unavailable."))?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) fn database_path(app: &tauri::AppHandle) -> PathBuf {
    app.state::<StorageRuntime>().database_path.clone()
}

#[tauri::command]
pub(crate) fn get_workflow_storage_context(
    runtime: tauri::State<'_, StorageRuntime>,
    window: tauri::Window,
) -> std::result::Result<StorageContext, &'static str> {
    if window.label() != "main" {
        return Err("Document ownership is unavailable.");
    }
    // Adapter-only identities/path are never tokens or rendered history values.
    runtime.context()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ownership_rejects_a_concurrent_handle_and_releases_on_drop() {
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random).expect("test identity");
        let name = random
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let root = std::env::temp_dir().join(format!("wb-owner-test-{name}"));
        let first = StorageRuntime::acquire(&root).expect("first owner");
        assert!(StorageRuntime::acquire(&root).is_err());
        let prior_owner = first.owner_id.clone();
        assert_eq!(first.database_path, root.join("core.db"));
        drop(first);
        let next = StorageRuntime::acquire(&root).expect("replacement after owner exit");
        assert_ne!(prior_owner, next.owner_id);
        drop(next);
        std::fs::remove_file(root.join("workflow-buttons.runtime.lock")).expect("owned test lock");
        std::fs::remove_dir(root).expect("empty owned test root");
    }

    #[test]
    fn relative_data_roots_are_rejected_before_creation() {
        assert!(StorageRuntime::acquire(Path::new("relative-owner-test")).is_err());
    }

    #[test]
    fn document_rotation_keeps_process_ownership_and_fails_closed() {
        let root =
            std::env::temp_dir().join(format!("wb-document-test-{}", random_identity().unwrap()));
        let runtime = StorageRuntime::acquire(&root).unwrap();
        let first = runtime.context().unwrap();
        let mut invalidated = false;
        runtime
            .replace_document(|| {
                invalidated = true;
                Ok(())
            })
            .unwrap();
        let next = runtime.context().unwrap();
        assert!(invalidated);
        assert_eq!(first.owner_id, next.owner_id);
        assert_ne!(first.document_id, next.document_id);
        assert!(StorageRuntime::acquire(&root).is_err());
        assert!(runtime
            .replace_document(|| Err(std::io::Error::other("synthetic invalidation failure")))
            .is_err());
        assert!(runtime.context().is_err());
        assert!(StorageRuntime::acquire(&root).is_err());
        drop(runtime);
        std::fs::remove_file(root.join("workflow-buttons.runtime.lock")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
