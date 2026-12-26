// SPDX-License-Identifier: GPL-3.0-or-later
use objc2::rc::autoreleasepool;
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{
    NSApplication, NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardItem,
    NSPasteboardTypePNG, NSPasteboardTypeTIFF, NSPasteboardWriting,
};
use objc2_foundation::{NSArray, NSData, NSDictionary};
use std::path::Path;

// Keep the original PNG (including 16-bit samples) for lossless paste back
// into the editor. Some AppKit consumers only request the TIFF flavor.
fn write_image(board: &NSPasteboard, bytes: &[u8]) -> Result<(), String> {
    let png = NSData::with_bytes(bytes);
    let tiff = NSBitmapImageRep::imageRepWithData(&png)
        .and_then(|image| image.TIFFRepresentation())
        .ok_or("Cannot prepare the clipboard image")?;
    let item = NSPasteboardItem::new();
    // SAFETY: Both constants are immutable AppKit pasteboard types.
    let (png_type, tiff_type) = unsafe { (NSPasteboardTypePNG, NSPasteboardTypeTIFF) };
    if !item.setData_forType(&png, png_type) || !item.setData_forType(&tiff, tiff_type) {
        return Err("Cannot prepare the image pasteboard item".into());
    }
    let object: &ProtocolObject<dyn NSPasteboardWriting> = ProtocolObject::from_ref(&*item);
    let items = NSArray::from_slice(&[object]);
    board.clearContents();
    if !board.writeObjects(&items) {
        return Err("macOS could not write the image to the pasteboard".into());
    }
    Ok(())
}

fn read_image(board: &NSPasteboard) -> Result<Option<Vec<u8>>, String> {
    // SAFETY: Both constants are immutable AppKit pasteboard types.
    let (png_type, tiff_type) = unsafe { (NSPasteboardTypePNG, NSPasteboardTypeTIFF) };
    if let Some(png) = board.dataForType(png_type) {
        return Ok(Some(png.to_vec()));
    }
    let Some(tiff) = board.dataForType(tiff_type) else {
        return Ok(None);
    };
    let image = NSBitmapImageRep::imageRepWithData(&tiff).ok_or("Invalid clipboard TIFF")?;
    // SAFETY: An empty properties dictionary requests the default PNG encoder.
    let png = unsafe {
        image.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    };
    Ok(Some(
        png.ok_or("Cannot convert the clipboard TIFF to PNG")?
            .to_vec(),
    ))
}

pub(crate) fn transfer(path: &Path, write: bool) -> Result<bool, String> {
    autoreleasepool(|_| {
        let board = NSPasteboard::generalPasteboard();
        if write {
            let bytes = std::fs::read(path).map_err(|e| format!("Read clipboard PNG: {e}"))?;
            write_image(&board, &bytes)?;
        } else if let Some(bytes) = read_image(&board)? {
            std::fs::write(path, bytes).map_err(|e| format!("Stage clipboard PNG: {e}"))?;
        } else {
            return Ok(false);
        }
        Ok(true)
    })
}

// The menu shortcut is shared by the canvas and WebKit text editors.
// When text has focus, forward the standard editing action to the first responder.
#[tauri::command]
pub(crate) fn clipboard_text_action(cut: bool) -> Result<(), String> {
    let mtm = objc2::MainThreadMarker::new().ok_or("Text editing requires the main thread")?;
    let app = NSApplication::sharedApplication(mtm);
    let action = if cut {
        objc2::sel!(cut:)
    } else {
        objc2::sel!(copy:)
    };
    // SAFETY: Standard one-argument responder actions with nil target and sender.
    unsafe { app.sendAction_to_from(action, None, None) };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_publishes_one_image_with_png_and_tiff() {
        // Never replace the user's general pasteboard when running tests.
        autoreleasepool(|_| {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let mut png = std::io::Cursor::new(Vec::new());
            image::RgbaImage::from_pixel(13, 7, image::Rgba([24, 64, 200, 128]))
                .write_to(&mut png, image::ImageFormat::Png)
                .unwrap();
            write_image(&board, png.get_ref()).unwrap();
            // A separate AppKit client must see an NSImage, without knowing
            // about the editor's temp files or requesting a specific flavor.
            let probe = std::process::Command::new("/usr/bin/osascript")
                .args([
                    "-l",
                    "JavaScript",
                    "-e",
                    r#"
                    ObjC.import('AppKit')
                    function run(args) {
                        const board = $.NSPasteboard.pasteboardWithName(args[0])
                        const image = $.NSImage.alloc.initWithPasteboard(board)
                        const rep = image.representations.firstObject
                        return rep.pixelsWide + 'x' + rep.pixelsHigh
                    }
                "#,
                ])
                .arg(board.name().to_string())
                .output()
                .unwrap();
            assert!(
                probe.status.success(),
                "{}",
                String::from_utf8_lossy(&probe.stderr)
            );
            assert_eq!(String::from_utf8_lossy(&probe.stdout).trim(), "13x7");
            let reader = NSPasteboard::pasteboardWithName(&board.name());
            assert_eq!(reader.pasteboardItems().unwrap().count(), 1);
            assert_eq!(read_image(&reader).unwrap().unwrap(), png.into_inner());
            let tiff = reader.dataForType(unsafe { NSPasteboardTypeTIFF }).unwrap();
            let item = NSPasteboardItem::new();
            assert!(item.setData_forType(&tiff, unsafe { NSPasteboardTypeTIFF }));
            reader.clearContents();
            assert!(reader.writeObjects(&NSArray::from_slice(&[ProtocolObject::from_ref(&*item)])));
            let decoded = image::load_from_memory(&read_image(&reader).unwrap().unwrap())
                .unwrap()
                .to_rgba8();
            assert_eq!(decoded.dimensions(), (13, 7));
            assert_eq!(decoded.get_pixel(0, 0)[3], 128);
            board.clearContents();
        });
    }
}
