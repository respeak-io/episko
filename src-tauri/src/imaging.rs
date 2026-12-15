//! Pictures for the image viewer and the markdown reader: which files are images, how each one
//! reaches the webview, folder thumbnails and animation frames (docs/markdown.md § Images).

use crate::platform::{ext_of, norm_path};
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use std::io::{BufReader, Cursor};
use std::path::Path;
use std::sync::Mutex;

const MD_IMAGE_CAP: u64 = 12 * 1024 * 1024;
const VIEW_IMAGE_CAP: u64 = 48 * 1024 * 1024;
const LIST_IMAGES_CAP: usize = 5000;
/// Decoded frames held for scrubbing; a longer animation plays as the webview plays it.
const ANIM_BUDGET: usize = 384 * 1024 * 1024;

/// How a picture reaches the webview.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Way {
    /// Both webviews decode it: the file goes as it is.
    Native(&'static str),
    /// Only WebKit decodes it, so only macOS shows it.
    WebKit(&'static str),
    /// Neither does: decoded here and sent as a PNG.
    Convert,
}

/// The one list of picture files. src/imgview.ts's `IMG_EXTS` mirrors it (test/imgview.test.ts).
fn way_of(ext: &str) -> Option<Way> {
    use Way::*;
    Some(match ext {
        "png" | "apng" => Native("image/png"),
        "jpg" | "jpeg" | "jfif" | "pjpeg" | "pjp" => Native("image/jpeg"),
        "gif" => Native("image/gif"),
        "webp" => Native("image/webp"),
        "svg" => Native("image/svg+xml"),
        "bmp" => Native("image/bmp"),
        "ico" => Native("image/x-icon"),
        "avif" => Native("image/avif"),
        "heic" => WebKit("image/heic"),
        "heif" => WebKit("image/heif"),
        "jxl" => WebKit("image/jxl"),
        "tif" | "tiff" | "tga" | "qoi" | "ppm" | "pgm" | "pbm" | "pam" | "pnm" => Convert,
        _ => return None,
    })
}

/// What this side decodes, so can make a thumbnail of. src/imgview.ts's `HOST_EXTS` mirrors it.
fn host_decodes(ext: &str) -> bool {
    way_of(ext) == Some(Way::Convert)
        || matches!(ext, "png" | "apng" | "jpg" | "jpeg" | "jfif" | "pjpeg" | "pjp" | "gif" | "webp" | "bmp" | "ico")
}

fn sized(p: &Path, cap: u64, who: &str) -> Result<(), String> {
    let len = std::fs::metadata(p).map_err(|e| format!("{}: {e}", p.display()))?.len();
    if len > cap {
        return Err(format!("{}: {} MiB is more than {who}", p.display(), len / (1024 * 1024)));
    }
    Ok(())
}

/// The picture upright: a phone's photo carries its turn in EXIF, as the webview honours it.
fn decode(p: &Path) -> Result<DynamicImage, String> {
    let err = |e: &dyn std::fmt::Display| format!("{}: {e}", p.display());
    let mut dec = ImageReader::open(p)
        .map_err(|e| err(&e))?
        .with_guessed_format()
        .map_err(|e| err(&e))?
        .into_decoder()
        .map_err(|e| err(&e))?;
    let turn = dec.orientation().map_err(|e| err(&e))?;
    let mut img = DynamicImage::from_decoder(dec).map_err(|e| err(&e))?;
    img.apply_orientation(turn);
    Ok(img)
}

fn encode(img: &DynamicImage, as_jpeg: bool) -> Result<Vec<u8>, String> {
    let mut out = Cursor::new(Vec::new());
    let done = if as_jpeg {
        let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82);
        img.to_rgb8().write_with_encoder(enc)
    } else if matches!(img.color(), image::ColorType::Rgb32F | image::ColorType::Rgba32F) {
        // PNG has no float samples: a float TIFF goes down to 16 bits.
        DynamicImage::ImageRgba16(img.to_rgba16()).write_to(&mut out, ImageFormat::Png)
    } else {
        img.write_to(&mut out, ImageFormat::Png)
    };
    done.map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

/// An image as a data URI: the webview has no asset protocol, and an `<img>` never runs an
/// SVG's scripts, so a data URI is the whole trust story. `who` names the cap in the refusal.
fn image_data_uri(path: &str, cap: u64, who: &str) -> Result<String, String> {
    use base64::Engine as _;
    let p = Path::new(path);
    let ext = ext_of(p);
    let way = way_of(&ext).ok_or_else(|| format!("not an image: {path}"))?;
    sized(p, cap, who)?;
    let read = || std::fs::read(p).map_err(|e| format!("{path}: {e}"));
    let (mime, bytes) = match way {
        Way::Native(m) => (m, read()?),
        Way::WebKit(m) if cfg!(target_os = "macos") => (m, read()?),
        Way::WebKit(_) => return Err(format!("this system's webview can't draw {}; its default app can", ext.to_uppercase())),
        Way::Convert => ("image/png", encode(&decode(p)?, false)?),
    };
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// An image a markdown document shows.
#[tauri::command(async)]
pub(crate) fn read_md_image(path: String) -> Result<String, String> {
    image_data_uri(&path, MD_IMAGE_CAP, "the reader draws")
}

/// One image for the image viewer, which draws a single picture and so takes a larger one.
#[tauri::command(async)]
pub(crate) fn read_image(path: String) -> Result<String, String> {
    image_data_uri(&path, VIEW_IMAGE_CAP, "the viewer draws")
}

#[derive(serde::Serialize)]
pub(crate) struct ImageEntry {
    path: String,
    bytes: u64,
    /// Milliseconds since the epoch, 0 when unknown: a retaken screenshot needs a new thumbnail.
    mtime: u64,
}

/// The images beside `path`, for the viewer's previous/next. Unsorted: src/imgview.ts orders them.
#[tauri::command(async)]
pub(crate) fn list_images(path: String) -> Result<Vec<ImageEntry>, String> {
    let dir = Path::new(&path).parent().ok_or_else(|| format!("no folder: {path}"))?;
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?.flatten() {
        if out.len() >= LIST_IMAGES_CAP {
            break;
        }
        let p = e.path();
        if way_of(&ext_of(&p)).is_none() {
            continue;
        }
        // `fs::metadata`, not the entry's: a symlinked screenshot is still a picture.
        match std::fs::metadata(&p) {
            Ok(m) if m.is_file() => {
                let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
                out.push(ImageEntry { path: norm_path(&p.to_string_lossy()), bytes: m.len(), mtime });
            }
            _ => {}
        }
    }
    Ok(out)
}

/// A picture at most `size` pixels on its long side: a JPEG, or a PNG when it has alpha.
fn thumb_bytes(path: &str, size: u32) -> Result<Vec<u8>, String> {
    let p = Path::new(path);
    if !host_decodes(&ext_of(p)) {
        return Err(format!("no thumbnail made here: {path}"));
    }
    sized(p, VIEW_IMAGE_CAP, "a thumbnail is made from")?;
    let img = decode(p)?;
    let s = size.clamp(16, 512);
    let small = if img.width() <= s && img.height() <= s { img } else { img.thumbnail(s, s) };
    encode(&small, !small.color().has_alpha())
}

/// A folder thumbnail as raw bytes, so a strip of them costs no base64.
#[tauri::command(async)]
pub(crate) fn image_thumb(path: String, size: u32) -> Result<tauri::ipc::Response, String> {
    thumb_bytes(&path, size).map(tauri::ipc::Response::new)
}

/// An animation decoded whole, each frame the full canvas in RGBA.
struct Frames {
    w: u32,
    h: u32,
    delays: Vec<u32>,
    rgba: Vec<Vec<u8>>,
}

/// `None` for a still picture, including a GIF or PNG of one frame.
fn decode_frames(p: &Path, budget: usize) -> Result<Option<Frames>, String> {
    let err = |e: &dyn std::fmt::Display| format!("{}: {e}", p.display());
    let file = || std::fs::File::open(p).map(BufReader::new).map_err(|e| err(&e));
    let ((w, h), frames) = match ext_of(p).as_str() {
        "gif" => {
            let d = image::codecs::gif::GifDecoder::new(file()?).map_err(|e| err(&e))?;
            (d.dimensions(), d.into_frames())
        }
        "png" | "apng" => {
            let d = image::codecs::png::PngDecoder::new(file()?).map_err(|e| err(&e))?;
            if !d.is_apng().map_err(|e| err(&e))? {
                return Ok(None);
            }
            (d.dimensions(), d.apng().map_err(|e| err(&e))?.into_frames())
        }
        "webp" => {
            let d = image::codecs::webp::WebPDecoder::new(file()?).map_err(|e| err(&e))?;
            if !d.has_animation() {
                return Ok(None);
            }
            (d.dimensions(), d.into_frames())
        }
        _ => return Ok(None),
    };
    let per = (w as usize) * (h as usize) * 4;
    // Before the first frame: these decoders run without limits and allocate the declared canvas.
    if per > budget {
        return Err(format!("{}: too long to step through frame by frame", p.display()));
    }
    let mut out = Frames { w, h, delays: Vec::new(), rgba: Vec::new() };
    for f in frames {
        let f = f.map_err(|e| err(&e))?;
        if per * (out.rgba.len() + 1) > budget {
            return Err(format!("{}: too long to step through frame by frame", p.display()));
        }
        let (n, d) = f.delay().numer_denom_ms();
        out.delays.push((f64::from(n) / f64::from(d.max(1))).round() as u32);
        let (left, top, buf) = (f.left(), f.top(), f.into_buffer());
        // The decoders hand over whole canvases; a partial one is laid over the last frame.
        let canvas = if buf.dimensions() == (w, h) && left == 0 && top == 0 {
            buf
        } else {
            let mut c = match out.rgba.last() {
                Some(prev) => image::RgbaImage::from_raw(w, h, prev.clone()).unwrap_or_else(|| image::RgbaImage::new(w, h)),
                None => image::RgbaImage::new(w, h),
            };
            image::imageops::overlay(&mut c, &buf, i64::from(left), i64::from(top));
            c
        };
        out.rgba.push(canvas.into_raw());
    }
    Ok(if out.rgba.len() > 1 { Some(out) } else { None })
}

struct Held {
    path: String,
    rgba: Vec<Vec<u8>>,
}

/// One animation at a time, waiting for the viewer to take its frames.
static HELD: Mutex<Option<Held>> = Mutex::new(None);

#[derive(serde::Serialize)]
pub(crate) struct AnimInfo {
    width: u32,
    height: u32,
    delays: Vec<u32>,
}

/// Decodes `path`'s frames for the viewer to take one by one; `None` when it is not animated.
#[tauri::command(async)]
pub(crate) fn anim_open(path: String) -> Result<Option<AnimInfo>, String> {
    sized(Path::new(&path), VIEW_IMAGE_CAP, "the viewer draws")?;
    let Some(f) = decode_frames(Path::new(&path), ANIM_BUDGET)? else { return Ok(None) };
    let info = AnimInfo { width: f.w, height: f.h, delays: f.delays };
    *HELD.lock().unwrap_or_else(|e| e.into_inner()) = Some(Held { path, rgba: f.rgba });
    Ok(Some(info))
}

/// Frame `index` of the held animation as raw RGBA. Handed over, not copied: each is taken once.
#[tauri::command(async)]
pub(crate) fn anim_frame(path: String, index: usize) -> Result<tauri::ipc::Response, String> {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    let h = held.as_mut().filter(|h| h.path == path).ok_or("that animation is no longer held")?;
    let buf = h.rgba.get_mut(index).map(std::mem::take).filter(|b| !b.is_empty()).ok_or("no such frame")?;
    Ok(tauri::ipc::Response::new(buf))
}

/// Lets `path`'s frames go; a newer animation opened meanwhile is left alone.
#[tauri::command(async)]
pub(crate) fn anim_close(path: String) {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    if held.as_ref().is_some_and(|h| h.path == path) {
        *held = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Delay, Frame, Rgba, RgbaImage};

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    fn gif(path: &Path, n: u32) {
        let f = std::fs::File::create(path).unwrap();
        let mut enc = image::codecs::gif::GifEncoder::new(f);
        let frames = (0..n).map(|i| {
            Frame::from_parts(RgbaImage::from_pixel(8, 4, Rgba([i as u8 * 40, 0, 0, 255])), 0, 0, Delay::from_numer_denom_ms(70, 1))
        });
        enc.encode_frames(frames).unwrap();
    }

    #[test]
    fn read_md_image_answers_a_data_uri_for_images_only() {
        let root = crate::testutil::scratch_dir();
        std::fs::write(root.join("a.png"), [0x89, b'P', b'N', b'G']).unwrap();
        std::fs::write(root.join("a.md"), "x").unwrap();
        let uri = read_md_image(s(&root.join("a.png"))).unwrap();
        assert!(uri.starts_with("data:image/png;base64,"), "{uri}");
        assert!(read_md_image(s(&root.join("a.md"))).is_err());
    }

    #[test]
    fn list_images_lists_the_pictures_beside_a_path() {
        let root = crate::testutil::scratch_dir();
        std::fs::write(root.join("b.PNG"), [1, 2, 3]).unwrap();
        std::fs::write(root.join("a.svg"), "<svg/>").unwrap();
        std::fs::write(root.join("c.tiff"), [1]).unwrap();
        std::fs::write(root.join("notes.md"), "x").unwrap();
        std::fs::create_dir(root.join("dir.png")).unwrap();
        let mut got = list_images(s(&root.join("a.svg"))).unwrap();
        got.sort_by(|a, b| a.path.cmp(&b.path));
        let names: Vec<_> = got.iter().map(|e| e.path.rsplit(['/', '\\']).next().unwrap().to_string()).collect();
        assert_eq!(names, ["a.svg", "b.PNG", "c.tiff"]);
        assert_eq!(got[1].bytes, 3);
        assert!(read_image(s(&root.join("notes.md"))).is_err());
        assert!(read_image(s(&root.join("b.PNG"))).unwrap().starts_with("data:image/png;base64,"));
    }

    /// A TIFF neither webview draws everywhere arrives as a PNG, the same picture.
    #[test]
    fn read_image_converts_what_no_webview_draws() {
        let root = crate::testutil::scratch_dir();
        let tif = root.join("scan.tif");
        RgbaImage::from_pixel(5, 3, Rgba([9, 99, 199, 255])).save(&tif).unwrap();
        let uri = read_image(s(&tif)).unwrap();
        let png = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, uri.strip_prefix("data:image/png;base64,").unwrap()).unwrap();
        let back = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(back.dimensions(), (5, 3));
        assert_eq!(back.get_pixel(4, 2), &Rgba([9, 99, 199, 255]));
        let hdr = root.join("float.tif");
        image::Rgb32FImage::from_pixel(4, 2, image::Rgb([0.5, 0.25, 1.0])).save(&hdr).unwrap();
        let uri = read_image(s(&hdr)).expect("a float TIFF still reaches the viewer");
        assert!(uri.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn read_image_names_what_only_macos_draws() {
        let root = crate::testutil::scratch_dir();
        std::fs::write(root.join("p.heic"), [0; 16]).unwrap();
        let got = read_image(s(&root.join("p.heic")));
        if cfg!(target_os = "macos") {
            assert!(got.unwrap().starts_with("data:image/heic;base64,"));
        } else {
            assert!(got.unwrap_err().contains("HEIC"));
        }
    }

    #[test]
    fn thumbnails_keep_the_shape_and_the_alpha() {
        let root = crate::testutil::scratch_dir();
        let wide = root.join("wide.png");
        RgbaImage::from_pixel(400, 200, Rgba([1, 2, 3, 128])).save(&wide).unwrap();
        let t = image::load_from_memory(&thumb_bytes(&s(&wide), 100).unwrap()).unwrap();
        assert_eq!((t.width(), t.height()), (100, 50));
        assert!(t.color().has_alpha(), "a see-through picture stays a PNG");
        let photo = root.join("photo.jpg");
        image::RgbImage::from_pixel(300, 600, image::Rgb([200, 10, 10])).save(&photo).unwrap();
        let t = thumb_bytes(&s(&photo), 120).unwrap();
        assert_eq!(&t[..2], [0xFF, 0xD8], "an opaque one is a JPEG");
        assert_eq!(image::load_from_memory(&t).unwrap().height(), 120);
        let tiny = root.join("tiny.png");
        RgbaImage::new(10, 10).save(&tiny).unwrap();
        assert_eq!(image::load_from_memory(&thumb_bytes(&s(&tiny), 100).unwrap()).unwrap().width(), 10, "never blown up");
        std::fs::write(root.join("v.svg"), "<svg/>").unwrap();
        assert!(thumb_bytes(&s(&root.join("v.svg")), 100).is_err(), "the webview makes a vector's");
    }

    #[test]
    fn frames_come_whole_with_their_delays() {
        let root = crate::testutil::scratch_dir();
        let anim = root.join("spin.gif");
        gif(&anim, 3);
        let f = decode_frames(&anim, ANIM_BUDGET).unwrap().expect("three frames");
        assert_eq!((f.w, f.h), (8, 4));
        assert_eq!(f.delays, [70, 70, 70]);
        assert_eq!(f.rgba.len(), 3);
        assert!(f.rgba.iter().all(|b| b.len() == 8 * 4 * 4));
        assert_eq!(f.rgba[2][0], 80, "frame 3 is its own colour, not frame 1's");
        let still = root.join("still.gif");
        gif(&still, 1);
        assert!(decode_frames(&still, ANIM_BUDGET).unwrap().is_none());
        let png = root.join("flat.png");
        RgbaImage::new(4, 4).save(&png).unwrap();
        assert!(decode_frames(&png, ANIM_BUDGET).unwrap().is_none());
        assert!(decode_frames(&anim, 8 * 4 * 4 * 2).is_err(), "past the budget it is refused, not cut short");
    }

    #[test]
    fn frames_are_handed_over_once() {
        let root = crate::testutil::scratch_dir();
        let anim = root.join("hand.gif");
        gif(&anim, 2);
        let path = s(&anim);
        let info = anim_open(path.clone()).unwrap().unwrap();
        assert_eq!(info.delays.len(), 2);
        assert!(anim_frame(path.clone(), 1).is_ok());
        assert!(anim_frame(path.clone(), 1).is_err(), "taken already");
        assert!(anim_frame("elsewhere.gif".into(), 0).is_err());
        anim_close("elsewhere.gif".into());
        assert!(anim_frame(path.clone(), 0).is_ok(), "another picture's close leaves it be");
        anim_open(path.clone()).unwrap();
        anim_close(path.clone());
        assert!(anim_frame(path, 0).is_err());
    }
}
