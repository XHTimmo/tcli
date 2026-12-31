use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub(crate) const TEXT_LIMIT: u64 = 2 * 1024 * 1024;
pub(crate) const PDF_LIMIT: u64 = 64 * 1024 * 1024;
const IMAGE_LIMIT: u64 = 10 * 1024 * 1024;
static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
pub struct FileDocument {
    path: String,
    kind: &'static str,
    content: String,
    revision: String,
    format: String,
}

pub(crate) fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn read_bounded(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(crate::err)?;
    let metadata = file.metadata().map_err(crate::err)?;
    if !metadata.is_file() {
        return Err("只能打开普通文件".into());
    }
    if metadata.len() > limit {
        return Err(format!("文件过大，最多支持 {} MiB", limit / 1024 / 1024));
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(crate::err)?;
    if bytes.len() as u64 > limit {
        return Err("文件读取过程中超出大小限制".into());
    }
    Ok(bytes)
}

fn text_content(bytes: &[u8]) -> Result<(&str, bool, bool), String> {
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let text = std::str::from_utf8(if bom { &bytes[3..] } else { bytes })
        .map_err(|_| "暂不支持此编码，请使用 UTF-8 文本文件".to_string())?;
    if text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\u{c}')) {
        return Err("此文件包含二进制内容，无法作为文本编辑".into());
    }
    let crlf = text.contains("\r\n") && !text.replace("\r\n", "").contains('\n');
    Ok((text, bom, crlf))
}

fn image_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn is_pdf(path: &Path) -> bool {
    path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
}

fn document_limit(path: &Path) -> u64 {
    if image_mime(path).is_some() { IMAGE_LIMIT } else { TEXT_LIMIT }
}

fn read_document(path: &Path) -> Result<FileDocument, String> {
    let path = fs::canonicalize(path).map_err(crate::err)?;
    decode_document(&path, |limit| read_bounded(&path, limit))
}

pub(crate) fn decode_document(path: &Path, read: impl FnOnce(u64) -> Result<Vec<u8>, String>) -> Result<FileDocument, String> {
    if is_pdf(&path) {
        return Ok(FileDocument {
            path: path.to_string_lossy().into_owned(), kind: "pdf", content: String::new(),
            revision: String::new(), format: "PDF".into(),
        });
    }
    let mime = image_mime(&path);
    let bytes = read(document_limit(path))?;
    let revision = revision(&bytes);
    let (kind, content, format) = if let Some(mime) = mime {
        ("image", format!("data:{mime};base64,{}", STANDARD.encode(&bytes)), format!("{:.1} KiB", bytes.len() as f64 / 1024.0))
    } else {
        let (text, bom, crlf) = text_content(&bytes)?;
        ("text", text.replace("\r\n", "\n"), format!("UTF-8{} · {}", if bom { " BOM" } else { "" }, if crlf { "CRLF" } else { "LF" }))
    };
    Ok(FileDocument { path: path.to_string_lossy().into_owned(), kind, content, revision, format })
}

#[tauri::command]
pub fn open_in_explorer(path: String) -> Result<(), String> {
    let path = fs::canonicalize(path).map_err(crate::err)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Explorer does not handle the extended-length prefix returned by canonicalize.
        let text = path.to_string_lossy();
        let shell_path = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
        };
        let mut command = std::process::Command::new("explorer.exe");
        if path.is_dir() {
            command.arg(&shell_path);
        } else {
            command.raw_arg(format!("/select,\"{shell_path}\""));
        }
        command.spawn().map_err(crate::err)?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("open");
        if path.is_file() { command.arg("-R"); }
        command.arg(&path).spawn().map_err(crate::err)?;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let directory = if path.is_dir() { path.as_path() } else { path.parent().ok_or("文件路径无效")? };
        std::process::Command::new("xdg-open").arg(directory).spawn().map_err(crate::err)?;
    }
    Ok(())
}

fn copy_into_directory(source: &Path, directory: &Path) -> Result<(), String> {
    let name = source.file_name().ok_or("文件名无效")?;
    if !fs::metadata(source).map_err(crate::err)?.is_file() {
        return Err("仅支持拖入普通文件".into());
    }
    let target = directory.join(name);
    if target.try_exists().map_err(crate::err)? {
        return Err("目标目录已有同名文件或目录".into());
    }
    let mut input = File::open(source).map_err(crate::err)?;
    let mut temp = tempfile::NamedTempFile::new_in(directory).map_err(crate::err)?;
    std::io::copy(&mut input, &mut temp).map_err(crate::err)?;
    temp.persist_noclobber(target).map_err(crate::err)?;
    Ok(())
}

#[tauri::command]
pub async fn copy_dropped_file(source: PathBuf, directory: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_into_directory(&source, &directory))
        .await.map_err(crate::err)?
}

#[tauri::command]
pub async fn read_file(path: String) -> Result<FileDocument, String> {
    tauri::async_runtime::spawn_blocking(move || read_document(Path::new(&path)))
        .await.map_err(crate::err)?
}

#[tauri::command]
pub async fn read_pdf(path: PathBuf) -> Result<tauri::ipc::Response, String> {
    if !is_pdf(&path) { return Err("请选择 PDF 文件".into()); }
    tauri::async_runtime::spawn_blocking(move || read_bounded(&path, PDF_LIMIT).map(tauri::ipc::Response::new))
        .await.map_err(crate::err)?
}

pub(crate) fn encode_document(original: &[u8], content: &str, expected: &str) -> Result<Vec<u8>, String> {
    if revision(original) != expected {
        return Err("文件已被其他程序修改，尚未保存。请先复制需要保留的修改，再重新读取文件。".into());
    }
    let (_, bom, crlf) = text_content(original)?;
    let normalized = content.replace("\r\n", "\n");
    let encoded = if crlf { normalized.replace('\n', "\r\n") } else { normalized };
    let mut bytes = Vec::new();
    if bom { bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]); }
    bytes.extend_from_slice(encoded.as_bytes());
    if bytes.len() as u64 > TEXT_LIMIT {
        return Err("内容超过 2 MiB，无法保存".into());
    }
    Ok(bytes)
}

fn save_document(path: &Path, content: &str, expected: &str) -> Result<String, String> {
    let _lock = SAVE_LOCK.lock().map_err(crate::err)?;
    // Resolve links so replacing the file does not replace a symlink itself.
    let path: PathBuf = fs::canonicalize(path).map_err(crate::err)?;
    let original = read_bounded(&path, TEXT_LIMIT)?;
    let bytes = encode_document(&original, content, expected)?;
    let permissions = fs::metadata(&path).map_err(crate::err)?.permissions();
    if permissions.readonly() {
        return Err("文件为只读，无法保存".into());
    }
    // Write beside the original, then replace it atomically so a failed write cannot truncate it.
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("文件路径无效")?).map_err(crate::err)?;
    temp.write_all(&bytes).map_err(crate::err)?;
    temp.as_file().set_permissions(permissions).map_err(crate::err)?;
    temp.as_file().sync_all().map_err(crate::err)?;
    if revision(&read_bounded(&path, TEXT_LIMIT)?) != expected {
        return Err("文件在保存期间发生变化，请重新读取后再保存".into());
    }
    temp.persist(&path).map_err(crate::err)?;
    Ok(revision(&bytes))
}

#[tauri::command]
pub async fn save_file(path: String, content: String, revision: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_document(Path::new(&path), &content, &revision))
        .await.map_err(crate::err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_preserves_bom_crlf_and_detects_external_edits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("中文.txt");
        fs::write(&path, b"\xef\xbb\xbfhello\r\nworld\r\n").unwrap();
        let doc = read_document(&path).unwrap();
        assert_eq!(doc.content, "hello\nworld\n");
        assert_eq!(doc.format, "UTF-8 BOM · CRLF");
        let saved = save_document(&path, "你好\nworld\n", &doc.revision).unwrap();
        assert_eq!(fs::read(&path).unwrap(), "\u{feff}你好\r\nworld\r\n".as_bytes());
        fs::write(&path, "external").unwrap();
        assert!(save_document(&path, "overwrite", &saved).unwrap_err().contains("其他程序"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    }

    #[test]
    fn background_commands_reject_stale_revisions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("working.txt");
        fs::write(&path, "before").unwrap();
        tauri::async_runtime::block_on(async {
            let doc = read_file(path.to_string_lossy().into_owned()).await.unwrap();
            let revision = save_file(doc.path.clone(), "after".into(), doc.revision.clone()).await.unwrap();
            assert!(save_file(doc.path.clone(), "stale".into(), doc.revision).await.is_err());
            let saved = read_file(doc.path).await.unwrap();
            assert_eq!(saved.content, "after");
            assert_eq!(saved.revision, revision);
        });
    }

    #[test]
    fn rejects_binary_large_and_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, [0, 1, 2]).unwrap();
        assert!(read_document(&path).is_err());
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert!(read_document(&path).is_err());
        File::create(&path).unwrap().set_len(TEXT_LIMIT + 1).unwrap();
        assert!(read_document(&path).is_err());
        fs::remove_file(&path).unwrap();
        assert!(read_document(&path).is_err());
        assert!(save_document(&path, "new", "old").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn drop_copies_binary_file_and_preserves_existing_destination() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("目标");
        fs::create_dir(&dest).unwrap();
        let source = dir.path().join("文件.bin");
        fs::write(&source, [0, 255]).unwrap();
        copy_into_directory(&source, &dest).unwrap();
        assert_eq!(fs::read(&source).unwrap(), [0, 255]);
        fs::write(&source, [1]).unwrap();
        assert!(copy_into_directory(&source, &dest).is_err());
        assert_eq!(fs::read(dest.join("文件.bin")).unwrap(), [0, 255]);
        assert!(copy_into_directory(&dest, dir.path()).is_err());
    }

    #[test]
    fn empty_text_and_image_preview() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.txt");
        fs::write(&path, "").unwrap();
        let doc = read_document(&path).unwrap();
        let rev = save_document(&path, "first\n", &doc.revision).unwrap();
        assert_eq!(revision(&fs::read(&path).unwrap()), rev);
        assert_eq!(fs::read_to_string(&path).unwrap(), "first\n");
        let image = dir.path().join("test.PNG");
        fs::write(&image, [137, 80, 78, 71]).unwrap();
        let preview = read_document(&image).unwrap();
        assert_eq!(preview.kind, "image");
        assert!(preview.content.starts_with("data:image/png;base64,"));
    }
}
