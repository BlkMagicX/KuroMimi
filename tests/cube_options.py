"""Exercise the optional Cube rendering stack with a headless Matplotlib backend."""
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "research/cube"))


def check_text_rules(cube, root):
    def ink(text):
        return cube.mcolors.to_hex(text.get_color()).upper(), text.get_alpha()

    fig, left = cube.plt.subplots(figsize=(4, 3))
    right = left.twinx()
    line, = left.plot([0, 1], [2, 1], label="Mean")
    original = line.get_color()
    right.plot([0, 1], [4, 3], label="Terminal")
    title = fig.suptitle("Fidelity", color="blue", alpha=.2)
    panel = left.set_title("(a) Alignment", loc="left", color="red")
    x = left.set_xlabel("Time (s)", color="red")
    y = right.set_ylabel("Acceleration (m/s²)", color="green")
    right.tick_params(labelcolor="green")
    mark = cube.mark_point(left, 1, 1, "Minimum")
    cube.mark_point(right, 1, 3, "Minimum")
    label = left.annotate("A", (0, 2), (.2, 1.8), color="blue", alpha=.4,
                          arrowprops={"arrowstyle": "->", "color": "green"})
    key = cube.panel_legend(left, right, loc="lower left", labelcolor="blue")
    assert all(ink(t)[0] == "#000000" for t in key.get_texts())
    key = cube.shared_legend(fig, [left, right], loc="lower center", title="Series")
    assert [t.get_text() for t in key.get_texts()].count("Minimum") == 1
    key.get_title().set_color("purple")
    key.get_texts()[0].set_color("pink")
    paths = cube.save_figure(fig, root / "text", dpi=120, formats=("png", "pdf", "svg"),
                             strict_palette=True)
    assert all(path.stat().st_size > 100 for path in paths)
    for text in (title, panel, x, y, key.get_title(), *key.get_texts(), *right.get_yticklabels()):
        assert ink(text) == ("#000000", 1), text
    assert line.get_color() == original
    assert ink(label) == ("#FF0000", 1)
    assert cube.mcolors.to_hex(label.arrow_patch.get_edgecolor()) == "#ff0000"
    assert cube.mcolors.to_hex(mark.get_facecolors()[0]) == "#ff0000"
    handles = key.legend_handles if hasattr(key, "legend_handles") else key.legendHandles
    handle = handles[[t.get_text() for t in key.get_texts()].index("Minimum")]
    assert cube.mcolors.to_hex(handle.get_facecolors()[0]) == "#ff0000"

    fig = cube.plt.figure()
    panel = fig.subfigures()
    heading = panel.suptitle("Intensity", color="red")
    axis = panel.subplots()
    image = axis.imshow([[1, 2], [3, 4]])
    scale = panel.colorbar(image, ax=axis)
    scale.set_label("Signal", color="red")
    inset = axis.inset_axes([.1, .1, .25, .25])
    inset_title = inset.set_title("Detail", color="red")
    top = axis.secondary_xaxis("top").set_xlabel("Distance (mm)", color="red")
    cube.save_figure(fig, root / "nested", dpi=100)
    for text in (heading, scale.ax.yaxis.label, inset_title, top):
        assert ink(text) == ("#000000", 1), text

    for invalid in (
        lambda f, a: f.text(.5, .95, "Yellow shade indicates early layers"),
        lambda f, a: a.text(.5, -.1, "Additional note", transform=a.transAxes),
        lambda f, a: a.set_title("Fidelity (Sec. 4.2)"),
        lambda f, a: a.set_ylabel("Fit SLR (Higher is Better)"),
        lambda f, a: a.legend(a.lines, ["M3/M5/M8 mean"]),
        lambda f, a: a.legend(a.lines, ["M₀"]),
        lambda f, a: a.legend(a.lines, ["Mean (left)"]),
        lambda f, a: a.annotate("Yellow shade: early layers", (.5, .5)),
    ):
        fig, axis = cube.plt.subplots()
        axis.plot([1, 2])
        invalid(fig, axis)
        try:
            cube.save_figure(fig, root / "bad-text", formats=("svg", "png"), style_markers=False)
        except ValueError as exc:
            assert "external caption" in str(exc), exc
        else:
            raise AssertionError("Accepted invalid figure text")
        finally:
            cube.plt.close(fig)
        assert not list(root.glob("bad-text.*"))


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        os.environ["MPLBACKEND"] = "Agg"
        os.environ["MPLCONFIGDIR"] = str(root / "config")
        import cube_plot as cube
        from PIL import Image

        cube.apply_style()
        check_text_rules(cube, root)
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

    print("PASS Cube text, annotations, palettes, interpolation, legends, dual axes, PNG/PDF/SVG and DPI")


if __name__ == "__main__":
    main()
