# Brand

The logo: an integral inside a circle broken at the equator.

**Drop the original files here.** Nothing in this folder is generated or traced — a logo is
the one asset where "close enough" is not a thing, and an approximation that ships is one
nobody notices is wrong until it is everywhere.

## What to put here

| file | needed for | notes |
| --- | --- | --- |
| `logo.png` | the app icon | the original raster, largest size you have (1024px+ square) |
| `logo.svg` | everywhere in the UI | if you have the vector. Preferred — scales to any size, and can inherit the theme colour |

If only the PNG exists, that is fine: the icon is raster anyway, and the UI can use it at
fixed sizes. The SVG only matters for sharpness at arbitrary scales and for recolouring on
light palettes.

## Colour

The mark is white on black. On a light palette it needs to be black on light — which an SVG
can do for free with `fill="currentColor"`, and a PNG cannot. That is the practical reason
to prefer the vector if you have it; otherwise a second, inverted PNG.

## Cropped to their own bounds

Every mask here is trimmed to the ink it carries. `logo-mask.png` has no margin at all, and the
emblem has none either since it was re-cropped the same way. This is not tidiness: the UI draws
every mask with `mask-size: contain`, so transparent margin inside the file *is* a smaller mark on
screen. The emblem arrived with 19px of it at top and bottom, which drew the hammer and sickle 7%
shorter and 2.5% narrower than the Integra logo in the same box — and two marks that stand in the
same slot are only interchangeable if they were trimmed alike.

So a new emblem gets the same treatment before it ships. The crop is exact and resamples nothing:

```sh
ffmpeg -i emblem.png -vf crop=W:H:X:Y -pix_fmt rgba emblem-mask.png   # W/H/X/Y = the alpha's bounds
```

What the crop does *not* do is force the two marks to one shape. The drawing is wider than it is
tall, and it keeps its own proportion — a uniform scale, never a squash (`brand.py` and
`ops/downscale_art.py` in the TUI hold that line for the same art). Trimmed alike, both marks fill
the width of their box; the emblem is simply less tall, because it is a wider mark.

## Made symmetric

`logo-mask.png`, the mark the UI draws, is the original made exactly symmetric by `npm run brand`
(`symmetric()` in `scripts/make-brand.js`): the ring's left half mirrored onto its right, and the
integral moved by whole pixels to the ring's centre — it sat 12.5px of 740 to the left, and the
right bar was 4px short. Nothing is redrawn or resampled, and `logo.png` and the app icon are the
original as drawn.

## Not here

No traced reproductions, no redrawn variants, no "close enough" SVG. If a vector is needed
and does not exist, it gets traced from the original by a person with the original in front
of them, and replaces this note when it does.
