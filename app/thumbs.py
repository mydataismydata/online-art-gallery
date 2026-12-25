"""Thumbnail cache. Thumbs are width-bound JPEGs regenerated when the source mtime changes."""
import functools
import io
import itertools
import os

from PIL import Image, ImageChops, ImageCms, ImageOps

from . import config

# The whole point of this gallery is enormous images; the library is trusted.
Image.MAX_IMAGE_PIXELS = None


# ---------------- color ----------------
# The copies made here carry no color profile, and a browser reads a picture without
# one as sRGB. Plenty of museum photographs aren't: they're in Adobe RGB, eciRGB or
# ProPhoto, where the same numbers stand for stronger colors, so copied across as
# they are they come out muted. Those are converted to sRGB on the way.

# The mode a picture is converted in, by the color space its profile describes
# (bytes 16-20 of any ICC profile) and the mode it decodes to. A pair that isn't
# here is a profile that doesn't belong to its picture, and is ignored.
_CONVERT_AS = {
    (b"RGB ", "RGB"): "RGB",
    (b"RGB ", "RGBA"): "RGBA",
    (b"RGB ", "P"): "RGBA",
    (b"RGB ", "L"): "RGB",
    (b"GRAY", "L"): "L",
    (b"CMYK", "CMYK"): "CMYK",
}


def _transform(icc, mode):
    """The conversion from this profile to sRGB. Raises if the profile is damaged."""
    return ImageCms.buildTransform(
        io.BytesIO(icc), ImageCms.createProfile("sRGB"),
        mode, "RGBA" if mode == "RGBA" else "RGB",
        # Relative colorimetric, with black point compensation. Given as numbers
        # because Pillow has moved the names of both from one version to another.
        renderingIntent=1, flags=0x2000)


@functools.lru_cache(maxsize=64)
def _moves_colors(icc, mode):
    """Whether converting from this profile changes anything to speak of.

    sRGB is embedded under a dozen names ("sRGB IEC61966-2.1", "sRGB built-in", the
    compact "c2"), so it's told by what it does and not by what it's called: six
    steps of every channel, in every combination, go through the conversion. The
    sRGBs move none of them by more than 1 in 255, the wider spaces some by 50."""
    bands = Image.getmodebands(mode)
    steps = itertools.product(range(0, 256, 51), repeat=bands)
    probe = Image.frombytes(mode, (6 ** bands, 1), bytes(itertools.chain(*steps)))
    after = _transform(icc, mode).apply(probe)
    moved = ImageChops.difference(probe.convert(after.mode), after)
    return max(high for _, high in moved.getextrema()) > 4


def needs_srgb(im):
    """Whether an opened picture's colors have to be converted for its copies. Reads
    the header only. A profile that can't be read is ignored, and the picture copied
    as it is."""
    icc = im.info.get("icc_profile") or b""
    mode = _CONVERT_AS.get((icc[16:20], im.mode))
    if not mode:
        return False
    try:
        return _moves_colors(icc, mode)
    except Exception as e:
        print("color profile ignored in %s: %s" % (im.filename, e), flush=True)
        return False


def _stem(work):
    """What the names of a work's cached copies start with. Converted copies say so,
    or a muted one made before there was any converting would go on being served."""
    return "%s-%d%s" % (work["id"], int(work["mtime"]),
                        "-srgb" if work.get("to_srgb") else "")


def _flatten(im):
    """Composite alpha/palette onto the gallery's dark background and force RGB."""
    if "A" in im.mode or im.mode == "P":
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (24, 20, 17))
        bg.paste(im, mask=im.split()[-1])
        return bg
    if im.mode != "RGB":
        return im.convert("RGB")
    return im


def _reduce(im, work, box):
    """A picture as its copies show it: opaque, in sRGB, and no larger than `box`."""
    if not work.get("to_srgb"):
        im = _flatten(im)
        im.thumbnail(box, Image.LANCZOS)
        return im
    icc = im.info["icc_profile"]
    mode = _CONVERT_AS[icc[16:20], im.mode]
    if im.mode != mode:
        im = im.convert(mode)
    # Shrunk first: converting is slow work, and a copy needs few of the pixels. Then
    # in place where it can be, since a second copy of 100 megapixels is 400 MB.
    im.thumbnail(box, Image.LANCZOS)
    t = _transform(icc, mode)
    return _flatten(t.apply_in_place(im) if t.output_mode == mode else t.apply(im))


def thumb_for(work):
    """Return the path of a cached WebP thumbnail for a work dict, generating it if
    needed. WebP is ~30% smaller than JPEG at the same quality."""
    key = _stem(work) + ".webp"
    out = config.THUMB_DIR / key
    if out.exists():
        return out

    src = config.LIBRARY_DIR / work["rel"]
    im = Image.open(str(src))
    # JPEG fast-path: decode at reduced scale instead of full size.
    try:
        im.draft("RGB", (config.THUMB_WIDTH * 2, config.THUMB_WIDTH * 2))
    except Exception:
        pass
    im = ImageOps.exif_transpose(im)
    im = _reduce(im, work, (config.THUMB_WIDTH, config.THUMB_WIDTH * 4))

    tmp = config.THUMB_DIR / (key + ".part")
    im.save(str(tmp), "WEBP", quality=80, method=4)
    os.replace(str(tmp), str(out))
    return out


def view_for(work):
    """Path of a cached, screen-sized WebP for the fullscreen viewer, capped at
    config.VIEW_MAX on the long side. Far smaller than the original (which stays at
    /orig for a true full-resolution look/download), so it loads fast over a slow
    uplink."""
    key = "%s-v%d.webp" % (_stem(work), config.VIEW_MAX)
    out = config.THUMB_DIR / key
    if out.exists():
        return out

    src = config.LIBRARY_DIR / work["rel"]
    im = Image.open(str(src))
    try:
        im.draft("RGB", (config.VIEW_MAX, config.VIEW_MAX))
    except Exception:
        pass
    im = ImageOps.exif_transpose(im)
    im = _reduce(im, work, (config.VIEW_MAX, config.VIEW_MAX))

    tmp = config.THUMB_DIR / (key + ".part")
    im.save(str(tmp), "WEBP", quality=82, method=4)
    os.replace(str(tmp), str(out))
    return out


# Formats a browser renders directly in an <img>. Anything else — e.g. a TIFF
# that a museum (Cleveland does this) served with a .jpg name — is converted to
# JPEG once and cached, so the full-size viewer can actually display it.
_DISPLAY_MAX = 10000  # cap the long side of a conversion to stay within browser decode limits


def _is_web_displayable(path):
    try:
        with open(path, "rb") as f:
            head = f.read(12)
    except OSError:
        return True  # let the caller's existence check handle it
    if head.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"GIF87a", b"GIF89a")):
        return True
    return head[:4] == b"RIFF" and head[8:12] == b"WEBP"


def display_for(work):
    """Path to a browser-displayable version of a work's image. Returns the
    original for web formats (JPEG/PNG/WebP/GIF); for anything else (e.g. a TIFF
    saved with a .jpg name) returns a cached, full-size JPEG conversion."""
    src = config.LIBRARY_DIR / work["rel"]
    if _is_web_displayable(str(src)):
        return src
    key = _stem(work) + ".disp.jpg"
    out = config.THUMB_DIR / key
    if out.exists():
        return out
    im = ImageOps.exif_transpose(Image.open(str(src)))
    im = _reduce(im, work, (_DISPLAY_MAX, _DISPLAY_MAX))
    tmp = config.THUMB_DIR / (key + ".part")
    im.save(str(tmp), "JPEG", quality=90, optimize=True)
    os.replace(str(tmp), str(out))
    return out
