#!/usr/bin/env python3
"""Publication figure styling, legend placement and export."""

from __future__ import annotations

import json
import re
from io import BytesIO
from pathlib import Path
from typing import Mapping, Sequence

import matplotlib as mpl
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.container import ErrorbarContainer
from matplotlib.legend import Legend
from matplotlib.lines import Line2D
from matplotlib.markers import MarkerStyle

_PALETTE_FILE = Path(__file__).resolve().parents[1] / "skills/cube-plot-style/references" / "palette.json"
if not _PALETTE_FILE.is_file():
    _PALETTE_FILE = Path(__file__).resolve().parents[2] / "plugins/kuromimi/skills/cube-plot-style/references/palette.json"
with _PALETTE_FILE.open(encoding="utf-8") as stream:
    PALETTE = json.load(stream)
COLOR_RAMPS = {family: tuple(row) for family, row in PALETTE["ramps"].items()}
NEUTRAL = PALETTE["neutral"]
SCALAR_MAPS = PALETTE["scalar_maps"]
EMPHASIS = "#FF0000"


def density_cmap(family: str):
    """Interpolate sRGB from paper through the four family swatches."""
    row = family_shades(family, 4)
    stops = [NEUTRAL["paper"] if level == "paper" else row[level - 1]
             for level in PALETTE["density_stops"]]
    return mcolors.LinearSegmentedColormap.from_list(f"cube_density_{family}", stops, N=256)


def palette_inks(maps=()):
    """8-bit sRGB paint colors including the named continuous scales in use."""
    swatches = [c for row in COLOR_RAMPS.values() for c in row]
    fixed = set(swatches) | set(NEUTRAL.values()) | {EMPHASIS}
    fixed.update(mcolors.to_hex(darken(c)).upper() for c in swatches)
    for name in maps:
        if name in SCALAR_MAPS.values():
            cmap = mpl.colormaps[name]
        elif name.startswith("cube_density_") and name[13:] in COLOR_RAMPS:
            cmap = density_cmap(name[13:])
        else:
            raise ValueError(f"Unregistered colormap: {name}")
        colors = cmap(np.arange(cmap.N))[:, :3] * 255
        # Vector painters round; Matplotlib image encoders may truncate.
        for table in (np.rint(colors), np.floor(colors)):
            fixed.update("#" + bytes(row).hex().upper() for row in table.astype(np.uint8))
    return fixed


FALLBACK_COLORS = tuple(ramp[2] for ramp in COLOR_RAMPS.values())
FALLBACK_STYLES = (
    {"linestyle": "-", "marker": "s"},
    {"linestyle": "--", "marker": "^"},
    {"linestyle": "-.", "marker": "o"},
    {"linestyle": ":", "marker": "D"},
)
FALLBACK_HATCHES = ("////", "\\\\\\\\", "xxxx", "++++", "----", "....", "oooo")


def apply_style() -> None:
    """Apply the portable publication style without requiring SciencePlots."""
    mpl.rcParams.update(
        {
            "font.family": "serif",
            "font.serif": ["Times New Roman", "Times", "DejaVu Serif"],
            "mathtext.fontset": "stix",
            "axes.unicode_minus": False,
            "text.color": NEUTRAL["ink"],
            "axes.labelcolor": NEUTRAL["ink"],
            "axes.titlecolor": NEUTRAL["ink"],
            "legend.labelcolor": NEUTRAL["ink"],
            "xtick.labelcolor": NEUTRAL["ink"],
            "ytick.labelcolor": NEUTRAL["ink"],
            "xtick.color": NEUTRAL["ink"],
            "ytick.color": NEUTRAL["ink"],
            "grid.color": NEUTRAL["grid"],
            "image.cmap": SCALAR_MAPS["magnitude"],
            "axes.prop_cycle": mpl.cycler(color=FALLBACK_COLORS),
            "figure.facecolor": NEUTRAL["paper"],
            "axes.facecolor": NEUTRAL["paper"],
            "axes.edgecolor": NEUTRAL["frame"],
            "axes.linewidth": 0.8,
            "xtick.direction": "out",
            "ytick.direction": "out",
            "hatch.linewidth": 0.8 * 2 / 3,
            "font.size": 9, "axes.labelsize": 10, "axes.titlesize": 11,
            "xtick.labelsize": 8, "ytick.labelsize": 8, "legend.fontsize": 8,
            "axes.xmargin": 0.025, "axes.ymargin": 0.045,
            "pdf.fonttype": 42,
        }
    )


def darken(color: str, factor: float = PALETTE["edge_factor"]) -> tuple[float, float, float]:
    """Return an RGB edge color darkened by the canonical factor."""
    rgb = np.asarray(mcolors.to_rgb(color), dtype=float)
    return tuple(np.clip(rgb * factor, 0.0, 1.0))


def line_marker_style(color: str, size: float, *, hollow: bool = False) -> dict:
    """Return matching marker fill, edge and width for a line or legend handle."""
    return {
        "markerfacecolor": "none" if hollow else color,
        "markeredgecolor": color if hollow else NEUTRAL["paper"],
        "markeredgewidth": max(0.2, size / 16),
    }


def bar_fill_color(color: str) -> str:
    """Map a base swatch to its bar shade, or preserve an explicitly chosen shade."""
    base = mcolors.to_hex(color).upper()
    for row in COLOR_RAMPS.values():
        if row[2] == base:
            return row[1]
        if base in row:
            return base
    return base


def display_label(metric: str) -> str:
    return metric


def family_shades(family: str, count: int = 1) -> tuple[str, ...]:
    """Interpolate larger groups while preserving existing small palettes."""
    if count < 1:
        raise ValueError("count must be positive")
    indices = {1: (2,), 2: (0, 2), 3: (0, 2, 3), 4: (0, 1, 2, 3)}
    if count not in indices or family not in COLOR_RAMPS:
        colors = COLOR_RAMPS.get(family)
        if colors is None:
            base = np.asarray(mcolors.to_rgb(family))
            if count == 1:
                return (mcolors.to_hex(base),)
            colors = [0.7 + 0.3 * base, base, base * 0.5]
        cmap = mcolors.LinearSegmentedColormap.from_list("family", colors, N=max(count, 256))
        return tuple(mcolors.to_hex(cmap(x)) for x in np.linspace(0, 1, count))
    return tuple(COLOR_RAMPS[family][i] for i in indices[count])


def series_palette(kind: str, family: str | Sequence[str] | None = None, count: int = 1) -> tuple[str, ...]:
    """Select series colors for a process line, statistical line or bar."""
    level = {"process": 4, "statistics": 3, "bar": 2}[kind]
    if family is None:
        return tuple(ramp[level - 1] for ramp in COLOR_RAMPS.values())
    if not isinstance(family, str):
        colors = tuple(mcolors.to_hex(c, keep_alpha=True) for c in family)
        if not colors:
            raise ValueError("An explicit color sequence cannot be empty")
        return tuple(colors[i % len(colors)] for i in range(count))
    if count == 1 and family in COLOR_RAMPS:
        return (COLOR_RAMPS[family][level - 1],)
    return family_shades(family, count)


def scatter_color(points, family: str, *, role: str = "data") -> str:
    """Choose one shade for a categorical point cloud after setting final limits."""
    ramp = family_shades(family, 4)
    if points.get_array() is not None:
        raise ValueError("Use the scalar colormap for scatter points encoding a measured value")
    if role == "background":
        return ramp[0]
    if role == "focus":
        return ramp[3]
    if role != "data":
        raise ValueError("role must be data, background or focus")
    ax = points.axes
    ax.figure.canvas.draw()
    offsets = np.ma.asarray(points.get_offsets(), dtype=float).filled(np.nan)
    xy = points.get_offset_transform().transform(offsets)
    visible = np.isfinite(xy).all(axis=1) & ((xy >= ax.bbox.min) & (xy <= ax.bbox.max)).all(axis=1)
    if not np.any(visible):
        return ramp[2]
    sizes = np.asarray(points.get_sizes())
    area = np.median(sizes[visible] if sizes.size == len(visible) else sizes) if sizes.size else 36
    diameter = max(1., np.sqrt(area) * ax.figure.dpi / 72)
    cells = np.floor((xy[visible] - ax.bbox.min) / diameter)
    occupied = len(np.unique(cells, axis=0))
    overlap = 1 - occupied / len(cells)
    if overlap >= 0.3:
        return ramp[1]
    if overlap <= 0.05 and area <= 12:
        return ramp[3]
    return ramp[2]


def _hatch_for(metric: str, index: int) -> str:
    return FALLBACK_HATCHES[index % len(FALLBACK_HATCHES)]


def grouped_bar_layout(category_count: int, series_count: int) -> dict[str, object]:
    """Return the quantitative adaptive layout for a grouped bar chart."""
    if category_count < 1:
        raise ValueError("category_count must be at least 1")
    if series_count < 1:
        raise ValueError("series_count must be at least 1")

    figure_width = min(8.2, max(6.0, 4.35 + 0.55 * category_count))
    figure_height = min(4.3, 4.0 + 0.1 * max(0, min(category_count - 3, 3)))
    group_width = min(0.82, max(0.50, 0.164 * series_count))
    return {
        "figsize": (figure_width, figure_height),
        "group_width": group_width,
        "bar_width": group_width / series_count,
        "group_gap": 1.0 - group_width,
        "legend_ncol": 1 if series_count <= 5 else 2,
    }


def style_axis(ax: mpl.axes.Axes, *, axis: str = "both", zero_line: bool = False) -> None:
    """Apply canonical grid, spine, and optional zero-line treatment."""
    ax.grid(axis=axis, color=NEUTRAL["grid"], linestyle="-", linewidth=0.5, alpha=0.55)
    ax.set_axisbelow(True)
    for spine in ax.spines.values():
        spine.set_visible(True)
        spine.set_color(NEUTRAL["frame"])
        spine.set_linewidth(0.8)
    if zero_line:
        ax.axhline(0, color=NEUTRAL["baseline"], linewidth=0.8, zorder=1)


def plot_dual_axis_lines(
    x: Sequence[float],
    left_series: Mapping[str, Sequence[float]],
    right_series: Mapping[str, Sequence[float]],
    *,
    title: str = "",
    xlabel: str,
    left_ylabel: str,
    right_ylabel: str,
    figsize: tuple[float, float] = (6.0, 4.0),
    left_ylim: tuple[float, float] | None = None,
    right_ylim: tuple[float, float] | None = None,
    xlim: tuple[float, float] | None = None,
    legend_loc: str | tuple[float, float] | None = "best",
    dense_ticks: bool | None = None,
    line_kind: str = "statistics",
    color_family: str | Sequence[str] | None = None,
) -> tuple[mpl.figure.Figure, mpl.axes.Axes, mpl.axes.Axes]:
    """Create the canonical compact dual-axis line figure."""
    apply_style()
    x_values = np.asarray(x)
    if x_values.ndim != 1 or len(x_values) == 0:
        raise ValueError("x must be a non-empty one-dimensional sequence")

    if line_kind not in ("process", "statistics"):
        raise ValueError("line_kind must be process or statistics")
    palette = series_palette(line_kind, color_family, len(left_series) + len(right_series))
    fig, ax = plt.subplots(figsize=figsize)
    ax2 = ax.twinx()
    series_index = 0

    for target_ax, series in ((ax, left_series), (ax2, right_series)):
        for metric, values in series.items():
            y = np.asarray(values)
            if len(y) != len(x_values):
                raise ValueError(f"{metric} has {len(y)} values; expected {len(x_values)}")
            color = palette[series_index % len(palette)]
            line_style = FALLBACK_STYLES[series_index % len(FALLBACK_STYLES)]
            target_ax.plot(
                x_values,
                y,
                color=color,
                linewidth=2.0,
                markersize=6.0,
                **line_marker_style(color, 6.0),
                label=display_label(metric),
                alpha=1.0,
                **line_style,
            )
            series_index += 1

    ax.set_title(title, fontsize=12, fontweight="bold")
    ax.set_xlabel(xlabel, fontsize=12)
    ax.set_ylabel(left_ylabel, fontsize=12)
    ax2.set_ylabel(right_ylabel, fontsize=12)
    ax.set_xticks(x_values)

    if dense_ticks is None:
        dense_ticks = len(x_values) > 10
    if dense_ticks:
        ax.tick_params(axis="x", labelsize=7, labelrotation=45)
        for tick in ax.get_xticklabels():
            tick.set_horizontalalignment("right")
    else:
        ax.tick_params(axis="x", labelsize=10)
    ax.tick_params(axis="y", labelsize=9)
    ax2.tick_params(axis="y", labelsize=10)

    if left_ylim is not None:
        ax.set_ylim(*left_ylim)
    if right_ylim is not None:
        ax2.set_ylim(*right_ylim)
    if xlim is not None:
        ax.set_xlim(*xlim)

    style_axis(ax)
    fig.tight_layout()
    panel_legend(ax, ax2, loc=legend_loc, ncols=1)
    return fig, ax, ax2


def plot_grouped_dual_axis_bars(
    categories: Sequence[str | int | float],
    left_series: Mapping[str, Sequence[float]],
    right_series: Mapping[str, Sequence[float]],
    *,
    title: str = "",
    xlabel: str,
    left_ylabel: str,
    right_ylabel: str,
    figsize: tuple[float, float] | None = None,
    left_ylim: tuple[float, float] | None = None,
    right_ylim: tuple[float, float] | None = None,
    group_width: float | None = None,
    legend_loc: str | tuple[float, float] | None = "best",
    legend_ncol: int | None = None,
    color_family: str | Sequence[str] | None = None,
) -> tuple[mpl.figure.Figure, mpl.axes.Axes, mpl.axes.Axes]:
    """Create canonical grouped bars with adaptive geometry across two y axes."""
    apply_style()
    category_labels = [str(value) for value in categories]
    count = len(category_labels)
    if count == 0:
        raise ValueError("categories must not be empty")

    metrics = list(left_series) + list(right_series)
    if not metrics:
        raise ValueError("at least one series is required")
    palette = series_palette("bar", color_family, len(metrics))
    layout = grouped_bar_layout(count, len(metrics))
    if figsize is None:
        figsize = layout["figsize"]
    if group_width is None:
        group_width = layout["group_width"]
    if legend_ncol is None:
        legend_ncol = layout["legend_ncol"]
    if not 0 < group_width <= 1:
        raise ValueError("group_width must be in (0, 1]")

    x = np.arange(count, dtype=float)
    bar_width = group_width / len(metrics)
    group_left = x - group_width / 2.0
    fig, ax = plt.subplots(figsize=figsize)
    ax2 = ax.twinx()

    bar_series = [(target, metric, values)
                  for target, series in ((ax, left_series), (ax2, right_series))
                  for metric, values in series.items()]
    for index, (target_ax, metric, values) in enumerate(bar_series):
        y = np.asarray(values)
        if len(y) != count:
            raise ValueError(f"{metric} has {len(y)} values; expected {count}")
        color = palette[index % len(palette)]
        xpos = group_left + (index + 0.5) * bar_width
        target_ax.bar(
            xpos,
            y,
            width=bar_width,
            color=color,
            edgecolor=darken(color),
            linewidth=0.8,
            hatch=_hatch_for(metric, index),
            label=display_label(metric),
            alpha=1.0,
            zorder=3,
        )

    ax.set_xticks(x)
    ax.set_xticklabels(category_labels, fontsize=10)
    ax.set_xlabel(xlabel, fontsize=12)
    ax.set_ylabel(left_ylabel, fontsize=12)
    ax2.set_ylabel(right_ylabel, fontsize=12)
    ax.set_title(title, fontsize=12, fontweight="bold")
    ax.set_xlim(-0.55, count - 0.45)
    ax.tick_params(axis="both", labelsize=10)
    ax2.tick_params(axis="y", labelsize=10)
    if left_ylim is not None:
        ax.set_ylim(*left_ylim)
    if right_ylim is not None:
        ax2.set_ylim(*right_ylim)

    # Bars on both scales need the same visual origin. Expand automatic limits
    # just enough to keep all values visible while respecting any fixed scale.
    if left_series and right_series:
        ranges = [axis.get_ylim() for axis in (ax, ax2)]
        if any(lo > 0 or hi < 0 or hi <= lo for lo, hi in ranges):
            raise ValueError("Bar axis limits must increase and include zero")
        fractions = [-lo / (hi - lo) for lo, hi in ranges]
        fixed = [left_ylim is not None, right_ylim is not None]
        if all(fixed) and not np.isclose(*fractions):
            raise ValueError("Both fixed bar scales must place zero at the same height")
        if any(fixed):
            fraction = fractions[fixed.index(True)]
        else:
            below, above = max(fractions), 1 - min(fractions)
            fraction = below / (below + above)
        for axis, (lo, hi), is_fixed in zip((ax, ax2), ranges, fixed):
            if is_fixed:
                continue
            if (fraction == 0 and lo < 0) or (fraction == 1 and hi > 0):
                raise ValueError("Fixed bar scale needs room on both sides of zero")
            span = max(-lo / fraction if fraction else 0,
                       hi / (1 - fraction) if fraction < 1 else 0)
            axis.set_ylim(-fraction * span, (1 - fraction) * span)

    style_axis(ax, axis="y")
    fig.tight_layout()
    panel_legend(ax, ax2, loc=legend_loc, ncols=legend_ncol)
    return fig, ax, ax2


# Check clear cases only. Whether a name conveys the right meaning needs review.
_EXPLANATION = re.compile(
    r"\b(?:higher|lower|larger|smaller) is better\b|\b(?:sec\.|section)\s*\d"
    r"|\b(?:shade|shading|shaded area)\s*[:：]|\b(?:note|caption)\s*:"
    r"|越[高低大小]越好|第\s*\d[\d.]*\s*节|(?:说明|注释|阴影)\s*[:：]", re.I,
)
_PANEL_ID = re.compile(r"\([a-zA-Z]\)")


def _check_name(name, role):
    if role == "legend" and any(c.isnumeric() for c in name):
        raise ValueError(f"Use a legend name without numbers. Move values to the external caption: {name!r}")
    direction = role == "legend" and re.search(r"\((?:left|right|左轴|右轴)\)", name, re.I)
    if direction or _EXPLANATION.search(name):
        raise ValueError(f"Use a short {role} name. Move details to the external caption: {name!r}")


def mark_point(ax, x, y, label, *, marker="*", size=48):
    """Emphasize an observation. Build the panel or shared key afterwards."""
    if not label.strip() or label.startswith("_"):
        raise ValueError("Give the mark a visible legend name")
    _check_name(label, "legend")
    return ax.scatter(x, y, marker=marker, s=size, color=EMPHASIS, alpha=1,
                      label=label, zorder=5)


def _paint_text(text, color):
    text.set_color(color)
    text.set_alpha(1)


def _style_name(text, role):
    if text.get_visible():
        _check_name(text.get_text(), role)
        _paint_text(text, NEUTRAL["ink"])


def _style_annotation(ax, text):
    name = text.get_text().strip()
    if _PANEL_ID.fullmatch(name):
        _paint_text(text, NEUTRAL["ink"])
        return
    if name and text.get_transform() is ax.transAxes and not all(
        0 <= value <= 1 for value in text.get_position()
    ):
        raise ValueError(f"Move margin notes to the external caption: {name!r}")
    _check_name(name, "annotation")
    _paint_text(text, EMPHASIS)
    arrow = getattr(text, "arrow_patch", None)
    if arrow is not None:
        arrow.set_color(EMPHASIS)
        arrow.set_alpha(1)
    box = text.get_bbox_patch()
    if box is not None and box.get_edgecolor()[3]:
        box.set_edgecolor(EMPHASIS)


def _style_text(fig):
    """Visit nested panels, inset and secondary axes, colorbars and shared keys."""
    kinds = (mpl.figure.FigureBase, mpl.axes.Axes, mpl.axis.Axis, Legend)
    for obj in fig.findobj(lambda artist: isinstance(artist, kinds)):
        if not obj.get_visible():
            continue
        if isinstance(obj, Legend):
            for text in (obj.get_title(), *obj.get_texts()):
                _style_name(text, "legend")
        elif isinstance(obj, mpl.axis.Axis):
            _style_name(obj.label, "axis")
            obj.set_tick_params(which="both", labelcolor=NEUTRAL["ink"])
            _paint_text(obj.get_offset_text(), NEUTRAL["ink"])
            for tick in obj.get_ticklabels(which="both"):
                _paint_text(tick, NEUTRAL["ink"])
        elif isinstance(obj, mpl.axes.Axes):
            for title in (obj.title, obj._left_title, obj._right_title):
                _style_name(title, "title")
            for text in obj.texts:
                if text.get_visible():
                    _style_annotation(obj, text)
        else:
            headings = (obj._suptitle, obj._supxlabel, obj._supylabel)
            for text in obj.texts:
                name = text.get_text().strip()
                if not name or not text.get_visible():
                    continue
                if text not in headings and not _PANEL_ID.fullmatch(name):
                    raise ValueError(f"Move figure notes to the external caption: {name!r}")
                _style_name(text, "title")


def _entries(axes):
    entries = {}
    for axis in axes:
        if axis.get_legend() is not None:
            axis.get_legend().remove()
        handles, labels = axis.get_legend_handles_labels()
        for handle, label in zip(handles, labels):
            entries.setdefault(label, handle)
    return list(entries.values()), list(entries)


_FRAME = dict(facecolor=NEUTRAL["paper"], edgecolor=NEUTRAL["guide"], framealpha=.8,
              borderpad=.3, labelspacing=.22, handlelength=1.6, columnspacing=.8)


def panel_legend(axis, *twins, loc="best", ncols=1, **options):
    """One in-panel key for a panel and its twins. Call after plotting all data."""
    axes = (axis, *twins)
    handles, labels = _entries(axes)
    if not handles:
        return None
    host = axes[-1]
    positions = ("upper left", "upper right", "lower left", "lower right",
                 "center left", "center right", "upper center", "lower center", "center")
    if loc is None:
        return None
    style = {**_FRAME, **options, "labelcolor": NEUTRAL["ink"]}
    if loc == "best" and "bbox_to_anchor" not in options:
        from matplotlib.backends.backend_agg import RendererAgg
        fig = axis.figure
        renderer = RendererAgg(int(fig.bbox.width), int(fig.bbox.height), fig.dpi)
        fig.draw(renderer)
        pixels = np.asarray(renderer.buffer_rgba())[:, :, :3].min(axis=2)
        scores = []
        for position in positions:
            trial = host.legend(handles, labels, loc=position, ncols=ncols, **style)
            box = trial.get_window_extent(renderer)
            x0, y0 = np.floor(box.min).astype(int)
            x1, y1 = np.ceil(box.max).astype(int)
            height, width = pixels.shape
            region = pixels[max(0,height-y1):max(0,height-y0),
                            max(0,x0):min(width,x1)]
            fits = host.bbox.contains(*box.min) and host.bbox.contains(*box.max)
            scores.append((not fits, np.sum(255.0 - region)))
            trial.remove()
        loc = positions[min(range(len(scores)), key=scores.__getitem__)]
    return host.legend(handles, labels, loc=loc, ncols=ncols, **style)


def shared_legend(fig, axes, *, ncols=None, loc="outside upper center", **options):
    """One key above the composition, including entries from any supplied twins."""
    handles, labels = _entries(axes)
    for old in list(fig.legends):
        old.remove()
    if not handles:
        return None
    if loc is None:
        return None
    if isinstance(loc, str) and loc.startswith("outside"):
        fig.set_layout_engine("constrained")
    columns = min(ncols or len(labels), len(labels))
    while columns >= 1:
        key = fig.legend(handles, labels, loc=loc,
                         ncols=columns, **{**_FRAME, **options, "labelcolor": NEUTRAL["ink"]})
        fig.canvas.draw()
        if columns == 1 or key.get_window_extent().width <= fig.bbox.width * .97:
            return key
        key.remove()
        columns -= 1


def _style_line_markers(fig):
    legends = list(fig.legends)
    lines = []
    for axis in fig.axes:
        caps = {cap for group in axis.containers if isinstance(group, ErrorbarContainer)
                for cap in group.lines[1]}
        lines.extend(line for line in axis.lines if line not in caps)
        if axis.get_legend() is not None:
            legends.append(axis.get_legend())
    marked_labels = {line.get_label() for line in lines
                     if len(MarkerStyle(line.get_marker()).get_path().vertices)}
    for legend in legends:
        handles = getattr(legend, "legend_handles", None)
        if handles is None:  # Matplotlib < 3.7
            handles = legend.legendHandles
        for handle, text in zip(handles, legend.get_texts()):
            if isinstance(handle, Line2D) and text.get_text() in marked_labels:
                lines.append(handle)
    for line in lines:
        marker = MarkerStyle(line.get_marker())
        if not len(marker.get_path().vertices) or not line.get_markersize():
            continue
        face = mcolors.to_rgba(line.get_markerfacecolor())
        hollow = face[3] == 0 or face[:3] == (1.0, 1.0, 1.0)
        color = line.get_color() if hollow or not marker.is_filled() else NEUTRAL["paper"]
        line.set_markeredgecolor(color)
        line.set_markeredgewidth(max(0.2, line.get_markersize() / 16))


def save_figure(
    fig: mpl.figure.Figure,
    output_stem: str | Path,
    *,
    formats: Sequence[str] = ("png",),
    dpi: int = 600,
    pad_inches: float = 0.045,
    palette_maps: Sequence[str] = (),
    strict_palette: bool = False,
    style_markers: bool = True,
) -> list[Path]:
    """Export the requested formats. Registered paint validation is opt-in."""
    if not np.isfinite(dpi) or dpi <= 0:
        raise ValueError("dpi must be a positive finite number")
    _style_text(fig)
    if style_markers:
        _style_line_markers(fig)
    save_options = dict(dpi=dpi, bbox_inches="tight", pad_inches=pad_inches)
    suffixes = tuple(fmt.lstrip(".").lower() for fmt in formats)
    if not suffixes or any(fmt not in fig.canvas.get_supported_filetypes() for fmt in suffixes):
        raise ValueError("Select at least one supported figure format")
    proof = None
    if strict_palette:
        from check_palette import check_pdf

        maps = set(palette_maps)
        fixed_inks = palette_inks(palette_maps)

        def check_fixed(color):
            rgba = mcolors.to_rgba(color)
            if rgba[3] and mcolors.to_hex(rgba).upper() not in fixed_inks:
                raise ValueError(f"Unregistered paint color: {mcolors.to_hex(rgba)}")

        for ax in fig.axes:
            for artist in [*ax.images, *ax.collections]:
                if artist.get_array() is not None:
                    maps.add(artist.get_cmap().name)
            for patch in ax.patches:
                check_fixed(patch.get_facecolor())
                check_fixed(patch.get_edgecolor())
            for collection in ax.collections:
                if collection.get_array() is None:
                    for color in np.vstack((collection.get_facecolors(), collection.get_edgecolors())):
                        check_fixed(color)
            for line in ax.lines:
                check_fixed(line.get_color())
                if len(MarkerStyle(line.get_marker()).get_path().vertices):
                    check_fixed(line.get_markerfacecolor())
                    check_fixed(line.get_markeredgecolor())
        with BytesIO() as stream:
            fig.savefig(stream, format="pdf", **save_options)
            stream.seek(0)
            check_pdf(stream, maps)
            proof = stream.getvalue()
    stem = Path(output_stem)
    stem.parent.mkdir(parents=True, exist_ok=True)
    saved = []
    for suffix in suffixes:
        path = stem.with_suffix(f".{suffix}")
        if suffix == "pdf" and proof is not None:
            path.write_bytes(proof)
        else:
            fig.savefig(path, **save_options)
        saved.append(path)
    plt.close(fig)
    return saved
