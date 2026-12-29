# The markdown reader and the image viewer (`markdown.ts`, `mdreader.ts`, `imgview.ts`, `imgviewer.ts`)

A `.md` file opened from inside the app is read in `#mdDlg` rather than handed to the OS, and an
image file is shown in `#imgDlg`. The entry points are the ones that already opened files: a
MOD+click on a path in a pane (`openFilePath` in ./terminal), a Context-card row and ⌘P's ↵
(`openTouchedFile` in ./actions). All of them call `openFileOrRead`, the ONE place that decides
reader, viewer or OS; don't add a second extension test at a call site. `cc-markdown` holds the
Settings › Reader choices, the viewer's included (`imgOpen`, `imgBg`).

## The document is untrusted, and the webview is not sandboxed

`tauri.conf.json` sets `csp: null` and the reader lives in the main webview, so a script that
got into a rendered README could call every `#[tauri::command]` the app has. The renderer is
`marked` (GFM), and ./markdown overrides every token that could carry author markup:

- **Raw HTML never passes.** `htmlOut` keeps a short list of tag *names* (`kbd`, `sup`,
  `details`, …) and drops every attribute; any other tag is removed and its text kept. An
  `<img>` is re-emitted as one of ours, so a centred README logo still shows.
- **No link carries its URL as an `href`.** Every link is `href="#"` plus `data-mdurl` (http(s)
  and mailto only), `data-mdfile` (a path resolved against the document) or `data-mdanchor`.
  Any other scheme renders as text. mdreader's own click listener decides what each means.
- **Images.** A local image is `data-mdimg` with no `src`; mdreader reads it through
  `read_md_image` as a data URI (there is no asset protocol). A web image gets a `src` only when
  *Load images from the web* is on (off by default: a fetch tells the server you opened the file)
  and no proxy is set in Settings › Network, which the webview's own fetch would go around.
- Heading anchors are `data-mdh`, never `id`: a document's `#settings` must not collide with the
  app's own ids.

`test/markdown.test.ts` renders a list of hostile inputs and asserts no tag, handler, `style`,
`javascript:` or `src` survives. Add a case there before loosening anything above.

The thread renderer (./issue's `mdHtml`: issues, pull requests and review comments) goes through
the same `htmlOut`, with its own link and image rules (docs/dashboard.md), and `test/issue.test.ts`
runs its own hostile list. Loosening `htmlOut` loosens both.

## The backend half

`read_markdown` (platform.rs) and `read_md_image` (imaging.rs) each check the extension themselves
(`MD_EXTS`, `way_of`), so neither is a general file reader whatever the frontend sends. A document is cut
at 4 MiB and says so; an image over 12 MiB is refused with the reason drawn in its place.

## Links between documents

`resolveHref` resolves against the document's folder; a leading `/` resolves against the project
holding the document (the longest open session workdir that prefixes it), as GitHub does. A
markdown target opens in place and pushes onto the back stack; any other file goes to the OS.

## Images

`openImage` in ./imgviewer shows one picture on a stage, read through `read_image` as a data URI
(the same trust story as the reader's images; the cap is 48 MiB rather than 12, since it draws one).
The picture is laid out at its natural size, centred, and every zoom, pan, turn and mirror is one
CSS transform from ./imgview, so nothing reflows while it moves. A picture is decoded off the page
before it replaces the last one, so there is no frame at the wrong size.

- **What ←/→ walks.** Opened from a path, it is the picture's folder: `list_images` returns its
  images unsorted and `placeIn` orders them as a file manager does, putting the opened one back if
  the listing missed it. Opened from a picture in a document, it is that document's pictures, in
  order. A link wins over the picture inside it, so a linked screenshot still follows its link.
- **Keys stop at the dialog.** `#imgDlg` takes focus and its keydown handler stops the keys it uses,
  so ←/→ never reach a pane. Esc is also first in main.ts's chain, ahead of the reader it opens over.
- Neighbours are read ahead into a cache bounded by bytes, not entries: a folder of photos must
  not pin the webview's memory.

**Formats.** `way_of` in imaging.rs is the one list (`IMG_EXTS` mirrors it, held by
`test/imgview.test.ts`). What both webviews decode goes as the file; TIFF, TGA, QOI and the PNM
family are decoded by the `image` crate and sent as a PNG; HEIC and JPEG XL go as the file on macOS,
whose WebKit decodes them, and are refused by name elsewhere, where the viewer offers the default app.

**The strip.** A thumbnail per picture in the walk, folded away with T (`imgStrip` in `cc-markdown`).
Thumbnails load as they scroll into view, three at a time. `image_thumb` makes one host-side and
returns raw bytes (a JPEG, or a PNG with alpha, never base64); a vector, AVIF or HEIC is drawn small
by the webview from the whole file, only up to 8 MiB. They are kept as object URLs, 600 at most.

**Animation.** The `<img>` plays a GIF, APNG or animated WebP as the webview does. Meanwhile
`anim_open` decodes every frame host-side as a whole canvas, and the viewer takes them one by one
(`anim_frame` hands each over, it keeps no copy) into `ImageBitmap`s; then a canvas, under the same
transform, takes over so a frame can be stepped, scrubbed and slowed. Frames come from Rust because
the webview's own `ImageDecoder` is not in macOS's WebKit. Past 384 MiB of frames the animation
plays unstepped, as the webview plays it. Timing follows the browsers: 10 ms or less is 100 ms.

