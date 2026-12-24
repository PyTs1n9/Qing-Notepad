//! Linked folders: external directories the user adds to browse and edit in place.
//!
//! Product model (docs/decisions-linked-folders-v3.md): several folders live in a
//! single list, but the sidebar shows one view at a time. Adding a folder appends
//! to the list and never switches the current view. Built-in notes are not
//! touched here: the registry is one JSON file under the data root and document
//! bodies stay in the user's own files.
//!
//! Writes never truncate the target: bytes go to an exclusive temp file in the
//! same directory, are synced, then replace the target with `fs::rename`. Before
//! writing, the current bytes are hashed and compared against the revision the
//! renderer opened; a mismatch is reported as `LINKED_CONFLICT` so an external
//! editor's changes are never silently overwritten.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const STATE_FILE: &str = "linked-folders.json";
const STATE_VERSION: u32 = 1;
const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;
const MAX_LIST_ENTRIES: usize = 2000;

/// Serialises read-modify-write cycles on `linked-folders.json`.
static STATE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) const E_INVALID_PATH: &str = "LINKED_INVALID_PATH";
pub(crate) const E_RESERVED_PATH: &str = "LINKED_RESERVED_PATH";
pub(crate) const E_NOT_FOUND: &str = "LINKED_NOT_FOUND";
pub(crate) const E_OFFLINE: &str = "LINKED_OFFLINE";
pub(crate) const E_TOO_LARGE: &str = "LINKED_TOO_LARGE";
pub(crate) const E_BINARY: &str = "LINKED_BINARY";
pub(crate) const E_ENCODING: &str = "LINKED_UNSUPPORTED_ENCODING";
pub(crate) const E_READ_ONLY: &str = "LINKED_READ_ONLY";
pub(crate) const E_CONFLICT: &str = "LINKED_CONFLICT";
pub(crate) const E_MIXED_EOL: &str = "LINKED_MIXED_EOL";
pub(crate) const E_STATE_CORRUPT: &str = "LINKED_STATE_CORRUPT";
pub(crate) const E_STATE_VERSION: &str = "LINKED_STATE_VERSION";
pub(crate) const E_IO: &str = "LINKED_IO";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalError {
    pub code: String,
    pub message: String,
}

impl LocalError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

fn io_error(context: &str, error: std::io::Error) -> LocalError {
    LocalError::new(E_IO, format!("{context}：{error}"))
}

// ---------------------------------------------------------------------------
// Persisted registry
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredFolder {
    id: String,
    path: String,
    name: String,
    added_at: i64,
    #[serde(default)]
    read_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredState {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default = "default_current")]
    current: String,
    #[serde(default)]
    folders: Vec<StoredFolder>,
}

fn default_version() -> u32 {
    STATE_VERSION
}

fn default_current() -> String {
    "builtin".to_string()
}

impl Default for StoredState {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            current: default_current(),
            folders: Vec::new(),
        }
    }
}

/// Wire shape returned to the renderer.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedFolder {
    pub id: String,
    pub path: String,
    pub name: String,
    pub added_at: i64,
    pub read_only: bool,
    pub exists: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedFoldersState {
    pub current: String,
    pub folders: Vec<LinkedFolder>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub is_note: bool,
    pub size: u64,
    pub modified_ms: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDoc {
    pub content: String,
    pub encoding: String,
    pub eol: String,
    pub mixed_eol: bool,
    pub revision: String,
    pub size: u64,
    pub modified_ms: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn state_path(app: &AppHandle) -> Result<PathBuf, LocalError> {
    crate::storage::data_root(app)
        .map(|root| root.join(STATE_FILE))
        .map_err(|message| LocalError::new(E_IO, message))
}

fn load_state(path: &Path) -> Result<StoredState, LocalError> {
    if !path.exists() {
        return Ok(StoredState::default());
    }
    let raw = fs::read_to_string(path).map_err(|error| io_error("读取文件夹清单失败", error))?;
    let parsed: StoredState = serde_json::from_str(&raw).map_err(|error| {
        LocalError::new(
            E_STATE_CORRUPT,
            format!("文件夹清单无法解析（不会自动重建）：{error}"),
        )
    })?;
    if parsed.version > STATE_VERSION {
        return Err(LocalError::new(
            E_STATE_VERSION,
            format!(
                "文件夹清单版本 {} 高于当前支持的版本 {}",
                parsed.version, STATE_VERSION
            ),
        ));
    }
    Ok(parsed)
}

fn save_state(path: &Path, state: &StoredState) -> Result<(), LocalError> {
    let parent = path
        .parent()
        .ok_or_else(|| LocalError::new(E_IO, "数据目录不可用"))?;
    if !parent.is_dir() {
        return Err(LocalError::new(E_IO, "数据目录不存在，未写入文件夹清单"));
    }
    let bytes = serde_json::to_vec_pretty(state)
        .map_err(|error| LocalError::new(E_IO, format!("序列化文件夹清单失败：{error}")))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = parent.join(format!(".linked-folders-{}-{stamp}.tmp", std::process::id()));
    let write_result = (|| -> std::io::Result<()> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = options.open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(io_error("写入文件夹清单失败", error));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Paths and identity
// ---------------------------------------------------------------------------

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Canonical path without the verbatim prefix, using backslashes.
fn plain_path(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text
    }
}

fn path_key(path: &Path) -> String {
    plain_path(path).to_lowercase()
}

fn key_within(child: &str, parent: &str) -> bool {
    if child == parent {
        return true;
    }
    let mut prefix = parent.to_string();
    if !prefix.ends_with('\\') {
        prefix.push('\\');
    }
    child.starts_with(&prefix)
}

fn folder_id_for(path: &Path) -> String {
    format!("lf-{:016x}", fnv1a64(path_key(path).as_bytes()))
}

fn is_note_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".txt")
}

fn skipped_dir_name(name: &str) -> bool {
    matches!(name, "node_modules" | "__pycache__")
}

fn is_forbidden_part(part: &str) -> bool {
    part == ".." || part.contains(':') || part.contains('*') || part.contains('?')
}

/// Resolve a relative path inside `root`, refusing escapes and unsafe segments.
/// The target must exist; symlinks that lead outside the root are rejected.
fn resolve_in_folder(root: &Path, rel: &str) -> Result<PathBuf, LocalError> {
    let normalized = rel.replace('\\', "/");
    let trimmed = normalized.trim_matches('/');
    if normalized.starts_with('/') {
        return Err(LocalError::new(E_INVALID_PATH, "路径必须是相对路径"));
    }
    let mut out = root.to_path_buf();
    for part in trimmed.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if is_forbidden_part(part) {
            return Err(LocalError::new(E_INVALID_PATH, "路径包含非法片段"));
        }
        out.push(part);
    }
    let canonical_root =
        fs::canonicalize(root).map_err(|error| io_error("读取文件夹失败", error))?;
    let canonical_target = fs::canonicalize(&out).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => LocalError::new(E_NOT_FOUND, "文件或目录不存在"),
        _ => io_error("读取文件失败", error),
    })?;
    if !key_within(&path_key(&canonical_target), &path_key(&canonical_root)) {
        return Err(LocalError::new(E_INVALID_PATH, "路径超出文件夹范围"));
    }
    Ok(canonical_target)
}

fn find_folder<'a>(state: &'a StoredState, id: &str) -> Result<&'a StoredFolder, LocalError> {
    state
        .folders
        .iter()
        .find(|folder| folder.id == id)
        .ok_or_else(|| LocalError::new(E_NOT_FOUND, "文件夹不在链接列表中"))
}

fn require_online(folder: &StoredFolder) -> Result<PathBuf, LocalError> {
    let root = PathBuf::from(&folder.path);
    if !root.is_dir() {
        return Err(LocalError::new(
            E_OFFLINE,
            "文件夹当前不可用（可能被移动、删除或所在磁盘已断开）",
        ));
    }
    Ok(root)
}

fn folder_view(folder: &StoredFolder) -> LinkedFolder {
    LinkedFolder {
        id: folder.id.clone(),
        path: folder.path.clone(),
        name: folder.name.clone(),
        added_at: folder.added_at,
        read_only: folder.read_only,
        exists: Path::new(&folder.path).is_dir(),
    }
}

fn state_view(state: &StoredState) -> LinkedFoldersState {
    let current_valid = state.current == "builtin"
        || state.folders.iter().any(|folder| folder.id == state.current);
    LinkedFoldersState {
        current: if current_valid {
            state.current.clone()
        } else {
            "builtin".to_string()
        },
        folders: state.folders.iter().map(folder_view).collect(),
    }
}

// ---------------------------------------------------------------------------
// Text decoding / encoding
// ---------------------------------------------------------------------------

struct DecodedText {
    content: String,
    encoding: &'static str,
    eol: &'static str,
    mixed_eol: bool,
}

fn detect_eol(text: &str) -> (&'static str, bool) {
    let crlf = text.matches("\r\n").count();
    let bytes = text.as_bytes();
    let mut bare_lf = 0_usize;
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'\n' && (index == 0 || bytes[index - 1] != b'\r') {
            bare_lf += 1;
        }
    }
    if crlf > 0 && bare_lf > 0 {
        (if crlf >= bare_lf { "crlf" } else { "lf" }, true)
    } else if crlf > 0 {
        ("crlf", false)
    } else {
        ("lf", false)
    }
}

fn decode_raw(raw: &[u8]) -> Result<DecodedText, LocalError> {
    if raw.contains(&0) {
        return Err(LocalError::new(E_BINARY, "二进制文件，无法作为文本打开"));
    }
    let (body, has_bom) = match raw.strip_prefix(&[0xEF_u8, 0xBB, 0xBF]) {
        Some(rest) => (rest, true),
        None => (raw, false),
    };
    let (content, encoding) = if let Ok(text) = std::str::from_utf8(body) {
        (text.to_string(), if has_bom { "utf-8-bom" } else { "utf-8" })
    } else {
        if has_bom {
            return Err(LocalError::new(
                E_ENCODING,
                "文件带有 UTF-8 BOM 但内容不是合法 UTF-8",
            ));
        }
        let (decoded, _, had_errors) = encoding_rs::GB18030.decode(raw);
        if had_errors {
            return Err(LocalError::new(
                E_ENCODING,
                "无法无损解码文件编码，已拒绝打开以避免改坏原文",
            ));
        }
        (decoded.into_owned(), "gb18030")
    };
    let (eol, mixed_eol) = detect_eol(&content);
    Ok(DecodedText {
        content,
        encoding,
        eol,
        mixed_eol,
    })
}

fn encode_text(content: &str, encoding: &str, eol: &str) -> Result<Vec<u8>, LocalError> {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let with_eol = if eol == "crlf" {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };
    match encoding {
        "utf-8" => Ok(with_eol.into_bytes()),
        "utf-8-bom" => {
            let mut bytes = vec![0xEF, 0xBB, 0xBF];
            bytes.extend_from_slice(with_eol.as_bytes());
            Ok(bytes)
        }
        "gb18030" => {
            let (encoded, _, had_errors) = encoding_rs::GB18030.encode(&with_eol);
            if had_errors {
                return Err(LocalError::new(
                    E_ENCODING,
                    "正文包含 GB18030 无法表示的字符，无法按原编码保存",
                ));
            }
            Ok(encoded.into_owned())
        }
        other => Err(LocalError::new(
            E_ENCODING,
            format!("不支持的文本编码：{other}"),
        )),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn modified_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn text_doc_from_raw(raw: &[u8], meta: &fs::Metadata) -> Result<TextDoc, LocalError> {
    let decoded = decode_raw(raw)?;
    Ok(TextDoc {
        content: decoded.content,
        encoding: decoded.encoding.to_string(),
        eol: decoded.eol.to_string(),
        mixed_eol: decoded.mixed_eol,
        revision: sha256_hex(raw),
        size: meta.len(),
        modified_ms: modified_ms(meta),
    })
}

fn read_text_target(target: &Path) -> Result<TextDoc, LocalError> {
    let meta = fs::metadata(target).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => LocalError::new(E_NOT_FOUND, "文件不存在"),
        _ => io_error("读取文件信息失败", error),
    })?;
    if !meta.is_file() {
        return Err(LocalError::new(E_NOT_FOUND, "目标不是文件"));
    }
    if meta.len() > MAX_TEXT_BYTES {
        return Err(LocalError::new(
            E_TOO_LARGE,
            format!(
                "文件大小 {} 字节，超过 {} MiB 的文本编辑上限",
                meta.len(),
                MAX_TEXT_BYTES / 1024 / 1024
            ),
        ));
    }
    let raw = fs::read(target).map_err(|error| io_error("读取文件失败", error))?;
    text_doc_from_raw(&raw, &meta)
}

/// Replace `target` with `bytes` without truncating the original first.
fn replace_atomic(target: &Path, bytes: &[u8]) -> Result<(), LocalError> {
    let parent = target
        .parent()
        .ok_or_else(|| LocalError::new(E_INVALID_PATH, "目标没有父目录"))?;
    let permissions = fs::metadata(target).ok().map(|meta| meta.permissions());
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = parent.join(format!(
        ".qing-save-{}-{stamp}.tmp",
        std::process::id()
    ));
    let result = (|| -> std::io::Result<()> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        if let Some(permissions) = permissions {
            let _ = fs::set_permissions(&temp, permissions);
        }
        fs::rename(&temp, target)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(io_error("保存文件失败", error));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Command implementations (blocking)
// ---------------------------------------------------------------------------

fn list_impl(app: &AppHandle) -> Result<LinkedFoldersState, LocalError> {
    let path = state_path(app)?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = load_state(&path)?;
    Ok(state_view(&state))
}

fn add_impl(app: &AppHandle, raw_path: &str) -> Result<LinkedFoldersState, LocalError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(LocalError::new(E_INVALID_PATH, "路径为空"));
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err(LocalError::new(E_INVALID_PATH, "必须选择绝对路径的文件夹"));
    }
    let canonical = fs::canonicalize(&candidate).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => LocalError::new(E_NOT_FOUND, "文件夹不存在"),
        _ => io_error("读取文件夹失败", error),
    })?;
    let meta = fs::metadata(&canonical).map_err(|error| io_error("读取文件夹信息失败", error))?;
    if !meta.is_dir() {
        return Err(LocalError::new(E_INVALID_PATH, "只能添加文件夹"));
    }
    let clean = plain_path(&canonical);
    let clean_path = PathBuf::from(&clean);
    if clean_path.parent().is_none() {
        return Err(LocalError::new(E_RESERVED_PATH, "不能添加磁盘根目录"));
    }
    if let Ok(data_root) = crate::storage::data_root(app) {
        let resolved_root = fs::canonicalize(&data_root).unwrap_or(data_root);
        let data_key = path_key(&resolved_root);
        let candidate_key = clean.to_lowercase();
        if key_within(&candidate_key, &data_key) || key_within(&data_key, &candidate_key) {
            return Err(LocalError::new(
                E_RESERVED_PATH,
                "不能添加应用数据目录，或包含应用数据目录的上级文件夹",
            ));
        }
    }

    let path = state_path(app)?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut state = load_state(&path)?;
    let id = folder_id_for(&clean_path);
    if state.folders.iter().any(|folder| folder.id == id) {
        return Ok(state_view(&state));
    }
    let name = clean_path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| clean.clone());
    state.folders.push(StoredFolder {
        id,
        path: clean,
        name,
        added_at: now_ms(),
        read_only: false,
    });
    save_state(&path, &state)?;
    Ok(state_view(&state))
}

fn remove_impl(app: &AppHandle, id: &str) -> Result<LinkedFoldersState, LocalError> {
    let path = state_path(app)?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut state = load_state(&path)?;
    let before = state.folders.len();
    state.folders.retain(|folder| folder.id != id);
    if state.current == id {
        state.current = "builtin".to_string();
    }
    if state.folders.len() != before {
        save_state(&path, &state)?;
    }
    Ok(state_view(&state))
}

fn set_current_impl(app: &AppHandle, current: &str) -> Result<LinkedFoldersState, LocalError> {
    let path = state_path(app)?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut state = load_state(&path)?;
    if current != "builtin" && !state.folders.iter().any(|folder| folder.id == current) {
        return Err(LocalError::new(E_NOT_FOUND, "文件夹不在链接列表中"));
    }
    if state.current != current {
        state.current = current.to_string();
        save_state(&path, &state)?;
    }
    Ok(state_view(&state))
}

fn set_read_only_impl(
    app: &AppHandle,
    id: &str,
    read_only: bool,
) -> Result<LinkedFoldersState, LocalError> {
    let path = state_path(app)?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut state = load_state(&path)?;
    let folder = state
        .folders
        .iter_mut()
        .find(|folder| folder.id == id)
        .ok_or_else(|| LocalError::new(E_NOT_FOUND, "文件夹不在链接列表中"))?;
    if folder.read_only != read_only {
        folder.read_only = read_only;
        save_state(&path, &state)?;
    }
    Ok(state_view(&state))
}

fn snapshot_folder(app: &AppHandle, folder_id: &str) -> Result<StoredFolder, LocalError> {
    let path = state_path(app)?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = load_state(&path)?;
    find_folder(&state, folder_id).cloned()
}

fn list_dir_impl(
    app: &AppHandle,
    folder_id: &str,
    rel_dir: &str,
) -> Result<Vec<DirEntry>, LocalError> {
    let folder = snapshot_folder(app, folder_id)?;
    let root = require_online(&folder)?;
    let dir = resolve_in_folder(&root, rel_dir)?;
    let meta = fs::metadata(&dir).map_err(|error| io_error("读取目录失败", error))?;
    if !meta.is_dir() {
        return Err(LocalError::new(E_INVALID_PATH, "目标不是文件夹"));
    }
    let base = rel_dir.replace('\\', "/").trim_matches('/').to_string();
    let read = fs::read_dir(&dir).map_err(|error| io_error("读取目录失败", error))?;
    let mut entries: Vec<DirEntry> = Vec::new();
    for entry in read.flatten() {
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if file_type.is_dir() && skipped_dir_name(&name) {
            continue;
        }
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        let is_dir = file_type.is_dir();
        let rel_path = if base.is_empty() {
            name.clone()
        } else {
            format!("{base}/{name}")
        };
        entries.push(DirEntry {
            name,
            rel_path,
            is_dir,
            is_note: !is_dir && is_note_name(&entry.file_name().to_string_lossy()),
            size: if is_dir { 0 } else { metadata.len() },
            modified_ms: if is_dir { 0 } else { modified_ms(&metadata) },
        });
        if entries.len() >= MAX_LIST_ENTRIES {
            break;
        }
    }
    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(entries)
}

fn read_impl(
    app: &AppHandle,
    folder_id: &str,
    rel_path: &str,
) -> Result<TextDoc, LocalError> {
    let folder = snapshot_folder(app, folder_id)?;
    let root = require_online(&folder)?;
    let target = resolve_in_folder(&root, rel_path)?;
    read_text_target(&target)
}

fn write_impl(
    app: &AppHandle,
    folder_id: &str,
    rel_path: &str,
    content: &str,
    expected_revision: &str,
) -> Result<TextDoc, LocalError> {
    let folder = snapshot_folder(app, folder_id)?;
    if folder.read_only {
        return Err(LocalError::new(E_READ_ONLY, "该文件夹已设为只读"));
    }
    let root = require_online(&folder)?;
    let target = resolve_in_folder(&root, rel_path)?;
    let meta = fs::metadata(&target).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => LocalError::new(E_NOT_FOUND, "文件不存在"),
        _ => io_error("读取文件信息失败", error),
    })?;
    if !meta.is_file() {
        return Err(LocalError::new(E_NOT_FOUND, "目标不是文件"));
    }
    if meta.len() > MAX_TEXT_BYTES {
        return Err(LocalError::new(
            E_TOO_LARGE,
            format!(
                "文件大小 {} 字节，超过 {} MiB 的文本编辑上限",
                meta.len(),
                MAX_TEXT_BYTES / 1024 / 1024
            ),
        ));
    }
    let raw = fs::read(&target).map_err(|error| io_error("读取文件失败", error))?;
    let current_revision = sha256_hex(&raw);
    if current_revision != expected_revision {
        return Err(LocalError::new(
            E_CONFLICT,
            "文件已在其他位置被修改，未写入",
        ));
    }
    let decoded = decode_raw(&raw)?;
    if decoded.mixed_eol {
        return Err(LocalError::new(
            E_MIXED_EOL,
            "原文件混用 CRLF 与 LF 换行，已拒绝写回以避免整篇变更",
        ));
    }
    let bytes = encode_text(content, decoded.encoding, decoded.eol)?;
    replace_atomic(&target, &bytes)?;
    let new_meta = fs::metadata(&target).map_err(|error| io_error("读取文件信息失败", error))?;
    text_doc_from_raw(&bytes, &new_meta)
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn linked_folders_list(app: AppHandle) -> Result<LinkedFoldersState, LocalError> {
    list_impl(&app)
}

#[tauri::command]
pub fn linked_folders_add(
    app: AppHandle,
    path: String,
) -> Result<LinkedFoldersState, LocalError> {
    add_impl(&app, &path)
}

#[tauri::command]
pub fn linked_folders_remove(
    app: AppHandle,
    id: String,
) -> Result<LinkedFoldersState, LocalError> {
    remove_impl(&app, &id)
}

#[tauri::command]
pub fn linked_folders_set_current(
    app: AppHandle,
    current: String,
) -> Result<LinkedFoldersState, LocalError> {
    set_current_impl(&app, &current)
}

#[tauri::command]
pub fn linked_folders_set_read_only(
    app: AppHandle,
    id: String,
    read_only: bool,
) -> Result<LinkedFoldersState, LocalError> {
    set_read_only_impl(&app, &id, read_only)
}

#[tauri::command]
pub async fn linked_folders_pick(app: AppHandle) -> Result<Option<String>, LocalError> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().blocking_pick_folder();
        match picked {
            None => Ok(None),
            Some(file_path) => file_path
                .into_path()
                .map(|path| Some(plain_path(&path)))
                .map_err(|error| LocalError::new(E_INVALID_PATH, error.to_string())),
        }
    })
    .await
    .map_err(|error| LocalError::new(E_IO, format!("目录选择器失败：{error}")))?
}

#[tauri::command]
pub async fn linked_folders_list_dir(
    app: AppHandle,
    folder_id: String,
    rel_dir: String,
) -> Result<Vec<DirEntry>, LocalError> {
    tauri::async_runtime::spawn_blocking(move || list_dir_impl(&app, &folder_id, &rel_dir))
        .await
        .map_err(|error| LocalError::new(E_IO, format!("目录读取失败：{error}")))?
}

#[tauri::command]
pub async fn linked_folders_read(
    app: AppHandle,
    folder_id: String,
    rel_path: String,
) -> Result<TextDoc, LocalError> {
    tauri::async_runtime::spawn_blocking(move || read_impl(&app, &folder_id, &rel_path))
        .await
        .map_err(|error| LocalError::new(E_IO, format!("文件读取失败：{error}")))?
}

#[tauri::command]
pub async fn linked_folders_write(
    app: AppHandle,
    folder_id: String,
    rel_path: String,
    content: String,
    expected_revision: String,
) -> Result<TextDoc, LocalError> {
    tauri::async_runtime::spawn_blocking(move || {
        write_impl(&app, &folder_id, &rel_path, &content, &expected_revision)
    })
    .await
    .map_err(|error| LocalError::new(E_IO, format!("文件保存失败：{error}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("qing-linked-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn folder_id_is_stable_and_case_insensitive() {
        let upper = PathBuf::from(r"D:\Notes\Project");
        let lower = PathBuf::from(r"d:\notes\project");
        assert_eq!(folder_id_for(&upper), folder_id_for(&lower));
        assert!(folder_id_for(&upper).starts_with("lf-"));
        assert_eq!(folder_id_for(&upper).len(), 19);
    }

    #[test]
    fn key_within_respects_component_boundaries() {
        assert!(key_within(r"d:\notes\a", r"d:\notes"));
        assert!(key_within(r"d:\notes", r"d:\notes"));
        assert!(!key_within(r"d:\notes2\a", r"d:\notes"));
        assert!(!key_within(r"d:\notes", r"d:\notes\a"));
    }

    #[test]
    fn note_names_are_case_insensitive() {
        assert!(is_note_name("a.md"));
        assert!(is_note_name("A.MD"));
        assert!(is_note_name("b.markdown"));
        assert!(is_note_name("c.txt"));
        assert!(!is_note_name("d.json"));
        assert!(!is_note_name("md"));
    }

    #[test]
    fn decode_preserves_encoding_and_eol() {
        let utf8 = decode_raw("hello\nworld\n".as_bytes()).unwrap();
        assert_eq!(utf8.encoding, "utf-8");
        assert_eq!(utf8.eol, "lf");
        assert!(!utf8.mixed_eol);

        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice("标题\r\n正文\r\n".as_bytes());
        let with_bom = decode_raw(&bom).unwrap();
        assert_eq!(with_bom.encoding, "utf-8-bom");
        assert_eq!(with_bom.eol, "crlf");

        let (gb, _, _) = encoding_rs::GB18030.encode("中文笔记");
        let gb_decoded = decode_raw(&gb).unwrap();
        assert_eq!(gb_decoded.encoding, "gb18030");
        assert_eq!(gb_decoded.content, "中文笔记");

        let mixed = decode_raw(b"a\r\nb\nc".as_slice()).unwrap();
        assert!(mixed.mixed_eol);
        assert!(decode_raw(b"\x00\x01").is_err());
    }

    #[test]
    fn encode_round_trips_supported_formats() {
        let bytes = encode_text("a\nb\n", "utf-8-bom", "crlf").unwrap();
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF]);
        assert_eq!(&bytes[3..], b"a\r\nb\r\n");

        let gb = encode_text("中文\n", "gb18030", "lf").unwrap();
        assert_eq!(encoding_rs::GB18030.decode(&gb).0, "中文\n");
    }

    #[test]
    fn resolve_rejects_escapes_and_missing_targets() {
        let root = scratch("resolve");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("a.md"), b"hi").unwrap();
        let resolved = resolve_in_folder(&root, "sub/a.md").unwrap();
        assert!(resolved.ends_with("a.md"));
        assert!(resolve_in_folder(&root, "../outside.md").is_err());
        assert!(resolve_in_folder(&root, "C:/Windows/win.ini").is_err());
        assert!(resolve_in_folder(&root, "missing.md").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn atomic_replace_keeps_original_until_success() {
        let root = scratch("atomic");
        let target = root.join("note.md");
        fs::write(&target, b"old").unwrap();
        replace_atomic(&target, b"new content").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new content");
        let leftovers: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn read_and_write_round_trip_and_detect_conflict() {
        let root = scratch("roundtrip");
        let target = root.join("note.md");
        fs::write(&target, b"line1\r\nline2\r\n").unwrap();
        let doc = read_text_target(&target).unwrap();
        assert_eq!(doc.eol, "crlf");
        assert_eq!(doc.content, "line1\r\nline2\r\n");

        let bytes = encode_text("line1\nline2\nline3\n", &doc.encoding, &doc.eol).unwrap();
        replace_atomic(&target, &bytes).unwrap();
        let after = read_text_target(&target).unwrap();
        assert_eq!(after.content, "line1\r\nline2\r\nline3\r\n");
        assert_ne!(after.revision, doc.revision);

        // Simulated external edit changes the revision.
        fs::write(&target, b"external").unwrap();
        let external = read_text_target(&target).unwrap();
        assert_ne!(external.revision, after.revision);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn state_file_rejects_corruption_instead_of_rebuilding() {
        let root = scratch("state");
        let path = root.join(STATE_FILE);
        fs::write(&path, b"{not json").unwrap();
        let error = load_state(&path).unwrap_err();
        assert_eq!(error.code, E_STATE_CORRUPT);

        fs::write(&path, br#"{"version":9,"current":"builtin","folders":[]}"#).unwrap();
        let error = load_state(&path).unwrap_err();
        assert_eq!(error.code, E_STATE_VERSION);

        fs::remove_file(&path).unwrap();
        let empty = load_state(&path).unwrap();
        assert_eq!(empty.current, "builtin");
        assert!(empty.folders.is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn state_view_falls_back_when_current_is_missing() {
        let state = StoredState {
            version: 1,
            current: "lf-missing".to_string(),
            folders: Vec::new(),
        };
        assert_eq!(state_view(&state).current, "builtin");
    }

    #[test]
    fn save_state_round_trips_atomically() {
        let root = scratch("save");
        let path = root.join(STATE_FILE);
        let state = StoredState {
            version: 1,
            current: "builtin".to_string(),
            folders: vec![StoredFolder {
                id: "lf-0000000000000001".to_string(),
                path: r"D:\Demo".to_string(),
                name: "Demo".to_string(),
                added_at: 42,
                read_only: true,
            }],
        };
        save_state(&path, &state).unwrap();
        let loaded = load_state(&path).unwrap();
        assert_eq!(loaded.folders.len(), 1);
        assert!(loaded.folders[0].read_only);
        assert_eq!(loaded.folders[0].path, r"D:\Demo");
        let _ = fs::remove_dir_all(&root);
    }
}
