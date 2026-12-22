//! Pure-Rust dynamic SQLite3 FFI wrapper loading Windows built-in `winsqlite3.dll`
//! (with automatic fallback to `sqlite3.dll`). Zero C compiler required.

#![allow(dead_code)]

use libloading::Library;
use std::ffi::{c_char, c_double, c_int, c_void, CStr, CString};
use std::path::Path;
use std::ptr;
use std::sync::{Mutex, OnceLock};

pub const SQLITE_OK: c_int = 0;
pub const SQLITE_ROW: c_int = 100;
pub const SQLITE_DONE: c_int = 101;
pub const SQLITE_INTEGER: c_int = 1;
pub const SQLITE_FLOAT: c_int = 2;
pub const SQLITE_TEXT: c_int = 3;
pub const SQLITE_BLOB: c_int = 4;
pub const SQLITE_NULL: c_int = 5;

const SQLITE_OPEN_READWRITE: c_int = 0x0000_0002;
const SQLITE_OPEN_CREATE: c_int = 0x0000_0004;
const SQLITE_OPEN_FULLMUTEX: c_int = 0x0001_0000;

type OpenV2Fn = unsafe extern "C" fn(*const c_char, *mut *mut c_void, c_int, *const c_char) -> c_int;
type CloseV2Fn = unsafe extern "C" fn(*mut c_void) -> c_int;
type ExecFn = unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void, *mut c_void, *mut *mut c_char) -> c_int;
type PrepareV2Fn = unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut *mut c_void, *mut *const c_char) -> c_int;
type StepFn = unsafe extern "C" fn(*mut c_void) -> c_int;
type FinalizeFn = unsafe extern "C" fn(*mut c_void) -> c_int;
type ResetFn = unsafe extern "C" fn(*mut c_void) -> c_int;
type BindNullFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
type BindInt64Fn = unsafe extern "C" fn(*mut c_void, c_int, i64) -> c_int;
type BindDoubleFn = unsafe extern "C" fn(*mut c_void, c_int, c_double) -> c_int;
type BindTextFn = unsafe extern "C" fn(*mut c_void, c_int, *const c_char, c_int, isize) -> c_int;
type ColCountFn = unsafe extern "C" fn(*mut c_void) -> c_int;
type ColNameFn = unsafe extern "C" fn(*mut c_void, c_int) -> *const c_char;
type ColTypeFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
type ColInt64Fn = unsafe extern "C" fn(*mut c_void, c_int) -> i64;
type ColDoubleFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_double;
type ColTextFn = unsafe extern "C" fn(*mut c_void, c_int) -> *const u8;
type ColBytesFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
type ErrMsgFn = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type LastInsertRowIdFn = unsafe extern "C" fn(*mut c_void) -> i64;
type ChangesFn = unsafe extern "C" fn(*mut c_void) -> c_int;
type BusyTimeoutFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
type FreeFn = unsafe extern "C" fn(*mut c_void);

struct SqliteApi {
    _lib: Library,
    open_v2: OpenV2Fn,
    close_v2: CloseV2Fn,
    exec: ExecFn,
    prepare_v2: PrepareV2Fn,
    step: StepFn,
    finalize: FinalizeFn,
    reset: ResetFn,
    bind_null: BindNullFn,
    bind_int64: BindInt64Fn,
    bind_double: BindDoubleFn,
    bind_text: BindTextFn,
    col_count: ColCountFn,
    col_name: ColNameFn,
    col_type: ColTypeFn,
    col_int64: ColInt64Fn,
    col_double: ColDoubleFn,
    col_text: ColTextFn,
    col_bytes: ColBytesFn,
    errmsg: ErrMsgFn,
    last_insert_rowid: LastInsertRowIdFn,
    changes: ChangesFn,
    busy_timeout: BusyTimeoutFn,
    free: FreeFn,
}

unsafe impl Send for SqliteApi {}
unsafe impl Sync for SqliteApi {}

static API: OnceLock<Result<SqliteApi, String>> = OnceLock::new();

fn api() -> Result<&'static SqliteApi, String> {
    let res = API.get_or_init(|| unsafe {
        let lib = Library::new("winsqlite3.dll")
            .or_else(|_| Library::new(r"C:\Windows\System32\winsqlite3.dll"))
            .or_else(|_| Library::new("sqlite3.dll"))
            .map_err(|e| format!("Cannot load winsqlite3.dll / sqlite3.dll: {e}"))?;

        macro_rules! load_sym {
            ($name:literal, $ty:ty) => {
                *lib.get::<$ty>($name)
                    .map_err(|e| format!("Missing SQLite symbol: {e}"))?
            };
        }

        Ok(SqliteApi {
            open_v2: load_sym!(b"sqlite3_open_v2\0", OpenV2Fn),
            close_v2: load_sym!(b"sqlite3_close_v2\0", CloseV2Fn),
            exec: load_sym!(b"sqlite3_exec\0", ExecFn),
            prepare_v2: load_sym!(b"sqlite3_prepare_v2\0", PrepareV2Fn),
            step: load_sym!(b"sqlite3_step\0", StepFn),
            finalize: load_sym!(b"sqlite3_finalize\0", FinalizeFn),
            reset: load_sym!(b"sqlite3_reset\0", ResetFn),
            bind_null: load_sym!(b"sqlite3_bind_null\0", BindNullFn),
            bind_int64: load_sym!(b"sqlite3_bind_int64\0", BindInt64Fn),
            bind_double: load_sym!(b"sqlite3_bind_double\0", BindDoubleFn),
            bind_text: load_sym!(b"sqlite3_bind_text\0", BindTextFn),
            col_count: load_sym!(b"sqlite3_column_count\0", ColCountFn),
            col_name: load_sym!(b"sqlite3_column_name\0", ColNameFn),
            col_type: load_sym!(b"sqlite3_column_type\0", ColTypeFn),
            col_int64: load_sym!(b"sqlite3_column_int64\0", ColInt64Fn),
            col_double: load_sym!(b"sqlite3_column_double\0", ColDoubleFn),
            col_text: load_sym!(b"sqlite3_column_text\0", ColTextFn),
            col_bytes: load_sym!(b"sqlite3_column_bytes\0", ColBytesFn),
            errmsg: load_sym!(b"sqlite3_errmsg\0", ErrMsgFn),
            last_insert_rowid: load_sym!(b"sqlite3_last_insert_rowid\0", LastInsertRowIdFn),
            changes: load_sym!(b"sqlite3_changes\0", ChangesFn),
            busy_timeout: load_sym!(b"sqlite3_busy_timeout\0", BusyTimeoutFn),
            free: load_sym!(b"sqlite3_free\0", FreeFn),
            _lib: lib,
        })
    });
    match res {
        Ok(a) => Ok(a),
        Err(e) => Err(e.clone()),
    }
}

#[derive(Clone, Debug)]
pub enum SqlVal {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
}

impl From<i64> for SqlVal {
    fn from(v: i64) -> Self { SqlVal::Int(v) }
}
impl From<i32> for SqlVal {
    fn from(v: i32) -> Self { SqlVal::Int(v as i64) }
}
impl From<u64> for SqlVal {
    fn from(v: u64) -> Self { SqlVal::Int(v as i64) }
}
impl From<usize> for SqlVal {
    fn from(v: usize) -> Self { SqlVal::Int(v as i64) }
}
impl From<f64> for SqlVal {
    fn from(v: f64) -> Self { SqlVal::Real(v) }
}
impl From<bool> for SqlVal {
    fn from(v: bool) -> Self { SqlVal::Int(if v { 1 } else { 0 }) }
}
impl From<&str> for SqlVal {
    fn from(v: &str) -> Self { SqlVal::Text(v.to_string()) }
}
impl From<String> for SqlVal {
    fn from(v: String) -> Self { SqlVal::Text(v) }
}
impl From<&String> for SqlVal {
    fn from(v: &String) -> Self { SqlVal::Text(v.clone()) }
}

pub struct SqliteConn {
    raw: Mutex<*mut c_void>,
}

unsafe impl Send for SqliteConn {}
unsafe impl Sync for SqliteConn {}

impl Drop for SqliteConn {
    fn drop(&mut self) {
        if let Ok(a) = api() {
            if let Ok(guard) = self.raw.lock() {
                let ptr = *guard;
                if !ptr.is_null() {
                    unsafe { (a.close_v2)(ptr); }
                }
            }
        }
    }
}

impl SqliteConn {
    pub fn open(path: &Path) -> Result<Self, String> {
        let a = api()?;
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let path_str = path.to_string_lossy().to_string();
        let c_path = CString::new(path_str).map_err(|e| e.to_string())?;
        let mut db_ptr: *mut c_void = ptr::null_mut();
        let rc = unsafe {
            (a.open_v2)(
                c_path.as_ptr(),
                &mut db_ptr,
                SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
                ptr::null(),
            )
        };
        if rc != SQLITE_OK || db_ptr.is_null() {
            let msg = if !db_ptr.is_null() {
                unsafe {
                    let s = CStr::from_ptr((a.errmsg)(db_ptr)).to_string_lossy().to_string();
                    (a.close_v2)(db_ptr);
                    s
                }
            } else {
                format!("sqlite3_open_v2 failed with code {rc}")
            };
            return Err(msg);
        }
        unsafe {
            (a.busy_timeout)(db_ptr, 5000);
        }
        let conn = Self { raw: Mutex::new(db_ptr) };
        let _ = conn.exec_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;");
        Ok(conn)
    }

    fn last_error(a: &SqliteApi, db: *mut c_void) -> String {
        unsafe {
            let p = (a.errmsg)(db);
            if p.is_null() {
                "SQLite error".to_string()
            } else {
                CStr::from_ptr(p).to_string_lossy().to_string()
            }
        }
    }

    pub fn exec_batch(&self, sql: &str) -> Result<(), String> {
        let a = api()?;
        let guard = self.raw.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let db = *guard;
        let c_sql = CString::new(sql).map_err(|e| e.to_string())?;
        let mut err_ptr: *mut c_char = ptr::null_mut();
        let rc = unsafe { (a.exec)(db, c_sql.as_ptr(), ptr::null_mut(), ptr::null_mut(), &mut err_ptr) };
        if rc != SQLITE_OK {
            let msg = if !err_ptr.is_null() {
                unsafe {
                    let s = CStr::from_ptr(err_ptr).to_string_lossy().to_string();
                    (a.free)(err_ptr as *mut c_void);
                    s
                }
            } else {
                Self::last_error(a, db)
            };
            return Err(msg);
        }
        Ok(())
    }

    unsafe fn bind_params(a: &SqliteApi, stmt: *mut c_void, params: &[SqlVal]) -> Result<(), String> {
        for (i, val) in params.iter().enumerate() {
            let idx = (i + 1) as c_int;
            let rc = match val {
                SqlVal::Null => (a.bind_null)(stmt, idx),
                SqlVal::Int(n) => (a.bind_int64)(stmt, idx, *n),
                SqlVal::Real(f) => (a.bind_double)(stmt, idx, *f),
                SqlVal::Text(s) => {
                    let bytes = s.as_bytes();
                    // SQLITE_TRANSIENT = -1
                    (a.bind_text)(stmt, idx, bytes.as_ptr() as *const c_char, bytes.len() as c_int, -1isize)
                }
            };
            if rc != SQLITE_OK {
                return Err(format!("SQLite bind error at param {idx}: code {rc}"));
            }
        }
        Ok(())
    }

    pub fn execute(&self, sql: &str, params: &[SqlVal]) -> Result<(i64, i32), String> {
        let a = api()?;
        let guard = self.raw.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let db = *guard;
        let c_sql = CString::new(sql).map_err(|e| e.to_string())?;
        let mut stmt: *mut c_void = ptr::null_mut();
        let rc = unsafe { (a.prepare_v2)(db, c_sql.as_ptr(), -1, &mut stmt, ptr::null_mut()) };
        if rc != SQLITE_OK || stmt.is_null() {
            return Err(format!("SQLite prepare failed ({sql}): {}", Self::last_error(a, db)));
        }
        let res = unsafe {
            if let Err(e) = Self::bind_params(a, stmt, params) {
                (a.finalize)(stmt);
                return Err(e);
            }
            let step_rc = (a.step)(stmt);
            if step_rc != SQLITE_DONE && step_rc != SQLITE_ROW {
                let err = Self::last_error(a, db);
                (a.finalize)(stmt);
                return Err(format!("SQLite execute failed: {err}"));
            }
            let rowid = (a.last_insert_rowid)(db);
            let ch = (a.changes)(db);
            (a.finalize)(stmt);
            Ok((rowid, ch))
        };
        res
    }

    pub fn query_json(&self, sql: &str, params: &[SqlVal]) -> Result<Vec<serde_json::Map<String, serde_json::Value>>, String> {
        let a = api()?;
        let guard = self.raw.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let db = *guard;
        let c_sql = CString::new(sql).map_err(|e| e.to_string())?;
        let mut stmt: *mut c_void = ptr::null_mut();
        let rc = unsafe { (a.prepare_v2)(db, c_sql.as_ptr(), -1, &mut stmt, ptr::null_mut()) };
        if rc != SQLITE_OK || stmt.is_null() {
            return Err(format!("SQLite prepare failed: {}", Self::last_error(a, db)));
        }

        let mut rows = Vec::new();
        unsafe {
            if let Err(e) = Self::bind_params(a, stmt, params) {
                (a.finalize)(stmt);
                return Err(e);
            }
            let col_n = (a.col_count)(stmt);
            let mut col_names = Vec::with_capacity(col_n as usize);
            for c in 0..col_n {
                let np = (a.col_name)(stmt, c);
                let name = if np.is_null() {
                    format!("col_{c}")
                } else {
                    CStr::from_ptr(np).to_string_lossy().to_string()
                };
                col_names.push(name);
            }
            loop {
                let step_rc = (a.step)(stmt);
                if step_rc == SQLITE_ROW {
                    let mut map = serde_json::Map::with_capacity(col_n as usize);
                    for c in 0..col_n {
                        let ctype = (a.col_type)(stmt, c);
                        let val = match ctype {
                            SQLITE_NULL => serde_json::Value::Null,
                            SQLITE_INTEGER => serde_json::Value::from((a.col_int64)(stmt, c)),
                            SQLITE_FLOAT => serde_json::Value::from((a.col_double)(stmt, c)),
                            SQLITE_TEXT | SQLITE_BLOB => {
                                let p = (a.col_text)(stmt, c);
                                let len = (a.col_bytes)(stmt, c).max(0) as usize;
                                if p.is_null() || len == 0 {
                                    serde_json::Value::String(String::new())
                                } else {
                                    let slice = std::slice::from_raw_parts(p, len);
                                    serde_json::Value::String(String::from_utf8_lossy(slice).to_string())
                                }
                            }
                            _ => serde_json::Value::Null,
                        };
                        map.insert(col_names[c as usize].clone(), val);
                    }
                    rows.push(map);
                } else if step_rc == SQLITE_DONE {
                    break;
                } else {
                    let err = Self::last_error(a, db);
                    (a.finalize)(stmt);
                    return Err(format!("SQLite step failed: {err}"));
                }
            }
            (a.finalize)(stmt);
        }
        Ok(rows)
    }

    pub fn query_one(&self, sql: &str, params: &[SqlVal]) -> Result<Option<serde_json::Map<String, serde_json::Value>>, String> {
        let mut rows = self.query_json(sql, params)?;
        Ok(if rows.is_empty() { None } else { Some(rows.remove(0)) })
    }
}
