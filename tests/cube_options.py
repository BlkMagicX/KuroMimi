"""Exercise the optional Cube rendering stack with a headless Matplotlib backend."""
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "research/cube"))


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        os.environ["MPLBACKEND"] = "Agg"
        os.environ["MPLCONFIGDIR"] = str(root / "config")
        import cube_plot as cube
        from PIL import Image

        cube.apply_style()
        for family in ("#108181", "green"):
            shades = cube.family_shades(family, 8)
            assert len(shades) == len(set(shades)) == 8
        assert cube.density_cmap("#156173").N == 256

        fig, axis = cube.plt.subplots(figsize=(3, 2))
        points = axis.scatter([1, 2, 3], [0, 1, 2], c="#239877")
        assert cube.scatter_color(points, "#239877")
        axis.plot([0, 2], [2, 3], color=shades[1], marker="o", label="demo")
        cube.panel_legend(axis, loc=(1.05, 0.2), frameon=False)
        cube.shared_legend(fig, [axis], loc="lower center")
        files = cube.save_figure(fig, root / "custom", dpi=175, formats=("png", "pdf", "svg"))
        assert len(files) == 3 and all(path.stat().st_size > 100 for path in files)
        with Image.open(files[0]) as image:
            assert abs(image.info["dpi"][0] - 175) < 0.01

        fig, axis = cube.plt.subplots(figsize=(2, 1))
        axis.plot([1, 2], color="#147862")
        try:
            cube.save_figure(fig, root / "invalid", strict_palette=True)
        except ValueError as exc:
            assert "unregistered" in str(exc).lower()
        else:
            raise AssertionError("Strict paint validation did not detect the custom color")
        finally:
            cube.plt.close(fig)
        assert not (root / "invalid.png").exists()

        fig, axis = cube.plt.subplots(figsize=(2, 1))
        axis.plot([1, 2])
        path = cube.save_figure(fig, root / "defaults", strict_palette=True)[0]
        with Image.open(path) as image:
            assert abs(image.info["dpi"][0] - 600) < 0.01

        for plot in (cube.plot_dual_axis_lines, cube.plot_grouped_dual_axis_bars):
            fig, left, right = plot(
                [1, 2], {"a": [1, 2]}, {"b": [4, 5]}, xlabel="Time",
                left_ylabel="A", right_ylabel="B", color_family=["#166700", "#7c3d01"],
                legend_loc=None,
            )
            assert left.get_legend() is None and right.get_legend() is None
            cube.save_figure(fig, root / plot.__name__, dpi=120)

    print("PASS Cube palettes, interpolation, legends, dual axes, PNG/PDF/SVG and DPI")


if __name__ == "__main__":
    main()
