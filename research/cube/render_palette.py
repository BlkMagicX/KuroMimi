"""Render the skill's English color reference from its canonical palette."""
from pathlib import Path

import matplotlib as mpl
import numpy as np
from cube_plot import (
    COLOR_RAMPS,
    NEUTRAL,
    PALETTE,
    SCALAR_MAPS,
    darken,
    density_cmap,
    mcolors,
)
from PIL import Image, ImageDraw, ImageFont


def render(path):
    fonts = Path(mpl.get_data_path()) / "fonts" / "ttf"
    sans = fonts / "DejaVuSans.ttf"
    mono = fonts / "DejaVuSansMono.ttf"
    image = Image.new("RGB", (1430, 1565), NEUTRAL["paper"])
    d = ImageDraw.Draw(image)

    def label(x, y, text, size=24, face=sans):
        d.text((x, y), text, font=ImageFont.truetype(face, size), fill=NEUTRAL["frame"])

    def strip(x, y, w, h, cmap):
        pixels = cmap(np.linspace(0, 1, w), bytes=True)[:, :3]
        image.paste(Image.fromarray(np.repeat(pixels[None], h, axis=0)), (x, y))

    label(35, 16, "Cube Plot Style", 42)
    label(37, 75, "Within one family:   2 groups = shades 1, 3     |     3 groups = 1, 3, 4     |     4 groups = 1, 2, 3, 4", 23)
    label(37, 111, "For scatter plots, choose the shade by point size, overlap, and role.", 21)
    for j, head in enumerate(("Shade 1", "Shade 2 / Bars", "Shade 3 / Statistical lines", "Shade 4 / Trajectories")):
        label(154 + 315*j, 153, head, 22)
    for i, (name, row) in enumerate(COLOR_RAMPS.items()):
        y = 195 + 126*i
        label(34, y+12, name.title(), 27)
        for j, color in enumerate(row):
            x = 154 + 315*j
            d.rectangle((x, y, x+294, y+53), fill=color)
            label(x, y+59, color, 23, mono)
            label(x, y+89, "RGB "+", ".join(map(str, bytes.fromhex(color[1:]))), 18, mono)
    label(35, 957, "Neutrals", 25)
    for i, (name, color) in enumerate(NEUTRAL.items()):
        x = 154 + i*156
        d.rectangle((x, 963, x+139, 995), fill=color, outline=NEUTRAL["grid"])
        label(x, 1000, name, 18, mono)
        label(x, 1026, color, 19, mono)
    label(35, 1093, f"Bar edges and hatches: {PALETTE['edge_factor']:.0%} of each fill channel", 24)
    for i, row in enumerate(COLOR_RAMPS.values()):
        x = 36 + i*229
        edge = mcolors.to_hex(darken(row[1])).upper()
        d.rectangle((x, 1139, x+205, 1178), fill=row[1], outline=edge, width=4)
        label(x, 1184, edge, 22, mono)
    label(35, 1240, "Continuous scales", 26)
    scale_labels = {"signed": "Signed, zero-centered", "magnitude": "Magnitude", "ordered_blue": "Ordered levels"}
    for i, (name, cmap) in enumerate(SCALAR_MAPS.items()):
        x = 36 + i*459
        strip(x, 1285, 425, 29, mpl.colormaps[cmap])
        label(x, 1321, f"{scale_labels[name]} / {cmap}", 21)
    label(35, 1393, "Density scales: sRGB interpolation from paper white through shades 1 to 4", 25)
    for i, family in enumerate(COLOR_RAMPS):
        x = 36 + i*229
        strip(x, 1442, 205, 31, density_cmap(family))
        label(x, 1484, family, 22, mono)
    image.save(path)


if __name__ == "__main__":
    render(Path(__file__).resolve().parents[2] / "plugins/kuromimi/skills/cube-plot-style/references" / "palette.png")
