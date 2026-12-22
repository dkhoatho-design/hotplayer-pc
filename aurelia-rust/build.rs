//! Build script: embeds `../assets/aurelia.ico` as Win32 RT_GROUP_ICON #1 inside `AURELIA-Rust.exe`
//! using pure-Rust `.res` generation + Windows built-in `cvtres.exe` (zero external dependencies).

use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn write_res_entry(out: &mut Vec<u8>, res_type: u16, res_id: u16, data: &[u8]) {
    let data_size = data.len() as u32;
    // Standard 32-byte header when both Type and Name are numeric IDs (0xFFFF, id)
    let header_size: u32 = 32;
    out.extend_from_slice(&data_size.to_le_bytes());
    out.extend_from_slice(&header_size.to_le_bytes());
    // Type: numeric ordinal
    out.extend_from_slice(&0xFFFFu16.to_le_bytes());
    out.extend_from_slice(&res_type.to_le_bytes());
    // Name: numeric ordinal
    out.extend_from_slice(&0xFFFFu16.to_le_bytes());
    out.extend_from_slice(&res_id.to_le_bytes());
    // DataVersion (4), MemoryFlags (2), LanguageId (2), Version (4), Characteristics (4)
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0x1030u16.to_le_bytes()); // MOVEABLE | PURE | DISCARDABLE
    out.extend_from_slice(&0x0409u16.to_le_bytes()); // en-US
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    out.extend_from_slice(data);
    while out.len() % 4 != 0 {
        out.push(0);
    }
}

fn build_icon_res(ico_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if ico_bytes.len() < 6 {
        return Err("ICO file too small".into());
    }
    let reserved = u16::from_le_bytes([ico_bytes[0], ico_bytes[1]]);
    let ico_type = u16::from_le_bytes([ico_bytes[2], ico_bytes[3]]);
    let count = u16::from_le_bytes([ico_bytes[4], ico_bytes[5]]) as usize;
    if reserved != 0 || ico_type != 1 || count == 0 || ico_bytes.len() < 6 + count * 16 {
        return Err("Invalid ICO header".into());
    }

    let mut res = Vec::new();
    // Required 32-byte empty RES header
    write_res_entry(&mut res, 0, 0, &[]);

    // Build GRPICONDIR (6 bytes + count * 14 bytes)
    let mut grp = Vec::with_capacity(6 + count * 14);
    grp.extend_from_slice(&0u16.to_le_bytes());
    grp.extend_from_slice(&1u16.to_le_bytes());
    grp.extend_from_slice(&(count as u16).to_le_bytes());

    for i in 0..count {
        let off = 6 + i * 16;
        let width = ico_bytes[off];
        let height = ico_bytes[off + 1];
        let color_count = ico_bytes[off + 2];
        let resv = ico_bytes[off + 3];
        let planes = u16::from_le_bytes([ico_bytes[off + 4], ico_bytes[off + 5]]);
        let bit_count = u16::from_le_bytes([ico_bytes[off + 6], ico_bytes[off + 7]]);
        let bytes_in_res = u32::from_le_bytes([
            ico_bytes[off + 8],
            ico_bytes[off + 9],
            ico_bytes[off + 10],
            ico_bytes[off + 11],
        ]) as usize;
        let img_offset = u32::from_le_bytes([
            ico_bytes[off + 12],
            ico_bytes[off + 13],
            ico_bytes[off + 14],
            ico_bytes[off + 15],
        ]) as usize;

        if img_offset + bytes_in_res > ico_bytes.len() {
            return Err(format!("ICO entry {i} out of bounds"));
        }
        let img_data = &ico_bytes[img_offset..img_offset + bytes_in_res];
        let icon_id = (i + 1) as u16;
        // RT_ICON = 3
        write_res_entry(&mut res, 3, icon_id, img_data);

        // GRPICONDIRENTRY (14 bytes)
        grp.push(width);
        grp.push(height);
        grp.push(color_count);
        grp.push(resv);
        grp.extend_from_slice(&(if planes == 0 { 1 } else { planes }).to_le_bytes());
        grp.extend_from_slice(&(if bit_count == 0 { 32 } else { bit_count }).to_le_bytes());
        grp.extend_from_slice(&(bytes_in_res as u32).to_le_bytes());
        grp.extend_from_slice(&icon_id.to_le_bytes());
    }

    // RT_GROUP_ICON = 14, ID = 1 (primary executable icon!)
    write_res_entry(&mut res, 14, 1, &grp);
    Ok(res)
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let ico_path = manifest_dir.join("..").join("assets").join("aurelia.ico");
    println!("cargo:rerun-if-changed={}", ico_path.display());

    if !ico_path.is_file() {
        println!("cargo:warning=aurelia.ico not found at {}", ico_path.display());
        return;
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let res_path = out_dir.join("aurelia_icon.res");
    let obj_path = out_dir.join("aurelia_icon.obj");

    let ico_bytes = fs::read(&ico_path).expect("Failed to read aurelia.ico");
    let res_bytes = build_icon_res(&ico_bytes).expect("Failed to build Win32 .res");
    fs::write(&res_path, &res_bytes).expect("Failed to write aurelia_icon.res");

    let cvtres = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\cvtres.exe";
    let status = Command::new(cvtres)
        .args([
            "/NOLOGO",
            "/MACHINE:X64",
            &format!("/OUT:{}", obj_path.display()),
            &res_path.to_string_lossy(),
        ])
        .status()
        .expect("Failed to invoke cvtres.exe");

    if !status.success() {
        panic!("cvtres.exe failed with status {status}");
    }

    println!("cargo:rustc-link-arg={}", obj_path.display());
}
