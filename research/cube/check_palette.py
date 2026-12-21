"""Check authored colors in Matplotlib vector PDFs against the Cube palette."""
import argparse
from pathlib import Path

import numpy as np
from cube_plot import COLOR_RAMPS, SCALAR_MAPS, palette_inks
from pypdf import PdfReader
from pypdf.generic import ContentStream


def rgb(values):
    return bytes(round(float(v) * 255) for v in values)


def pdf_colors(path):
    """Collect paint colors and embedded color tables, failing on unsupported content."""
    reader = PdfReader(path)
    found = set()
    visited = set()

    def read_stream(stream):
        for args, op in stream.operations:
            if op in (b"rg", b"RG"):
                found.add(rgb(args))
            elif op in (b"g", b"G"):
                found.add(rgb(args * 3))
            elif op in (b"sc", b"SC", b"scn", b"SCN"):
                values = [n for n in args if isinstance(n, (int, float))]
                if len(values) in (1, 3):
                    found.add(rgb(values * 3 if len(values) == 1 else values))
                elif values:
                    raise ValueError("Unsupported PDF color components")
            elif op in (b"cs", b"CS") and str(args[0]) not in ("/DeviceRGB", "/DeviceGray", "/Pattern"):
                raise ValueError(f"Unsupported PDF color space {args[0]}")
            elif op in (b"k", b"K", b"INLINE IMAGE"):
                raise ValueError(f"Unsupported PDF paint operation {op!r}")

    def resources(res):
        for kind in ("/XObject", "/Pattern", "/Shading"):
            for ref in res[kind].values() if kind in res else ():
                if ref.idnum in visited:
                    continue
                visited.add(ref.idnum)
                item = ref.get_object()
                if item.get("/Subtype") == "/Image":
                    space = item.get("/ColorSpace")
                    if isinstance(space, list) and space[:2] == ["/Indexed", "/DeviceRGB"]:
                        table = space[3].get_object()
                        data = (table.get_data() if hasattr(table, "get_data") else
                                table.original_bytes if hasattr(table, "original_bytes") else bytes(table))
                        found.update(data[i:i + 3] for i in range(0, (int(space[2]) + 1) * 3, 3))
                    elif space == "/DeviceRGB" and item["/BitsPerComponent"] == 8:
                        pixels = np.frombuffer(item.get_data(), dtype=np.uint8).reshape(-1, 3)
                        found.update(bytes(row) for row in np.unique(pixels, axis=0))
                    else:
                        raise ValueError(f"Unsupported PDF image color space {space!r}")
                elif kind == "/Shading":
                    if (item.get("/ShadingType"), item.get("/ColorSpace"), item.get("/BitsPerCoordinate"),
                        item.get("/BitsPerFlag"), item.get("/BitsPerComponent")) != (4, "/DeviceRGB", 32, 8, 8):
                        raise ValueError("Unsupported PDF shading encoding")
                    if list(item["/Decode"])[-6:] != [0, 1, 0, 1, 0, 1]:
                        raise ValueError("Unsupported PDF mesh color transform")
                    data = item.get_data()
                    found.update(data[i:i + 3] for i in range(9, len(data), 12))
                else:
                    read_stream(ContentStream(item, reader))
                if "/Resources" in item:
                    resources(item["/Resources"])

    for page in reader.pages:
        read_stream(page.get_contents())
        resources(page["/Resources"])
    return found


def check_pdf(path, maps=()):
    allowed = palette_inks(maps)
    missing = sorted(set("#" + v.hex().upper() for v in pdf_colors(path)) - allowed)
    if missing:
        raise ValueError(f"{path}: unregistered paint colors {', '.join(missing)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, nargs="+")
    parser.add_argument("--cmap", action="append", default=[],
                        choices=[*SCALAR_MAPS.values(), *("cube_density_" + f for f in COLOR_RAMPS)])
    options = parser.parse_args()
    for path in options.pdf:
        check_pdf(path, options.cmap)
