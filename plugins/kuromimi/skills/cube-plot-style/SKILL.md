---
name: cube-plot-style
description: Create and revise scientific figures, including trajectories, statistical line charts, bars, scatter plots, heatmaps, and qualitative comparisons.
---

# Cube Plot Style

The text and annotation rules below apply to every Cube figure, including custom palettes. Adapt the chart, series colors, dimensions and output format to the data and venue. Preserve accurate scales, units and uncertainty. Use `strict_palette=False` for custom series palettes. Additional subgroups may use interpolated shades. Choose vector PDF when scalable output is appropriate.

Within a workspace opened or resumed by KuroMimi, apply Cube to new or revised scientific figures, including follow-ups. Use the pinned remote workspace and its project interpreter. KuroMimi makes the local helpers and palette available to the plotting script through its `plot` command.

Outside KuroMimi, use this skill when the user explicitly invokes `$cube-plot-style`, or for figures in a task where the user explicitly invoked `$occam-code-skill`. Ordinary plotting requests outside those contexts retain the explicit-invocation policy.

By default use the [palette definition](references/palette.json) for data series. The [visual palette](references/palette.png) shows the categorical shades, neutrals, derived edges, and continuous scales. When applying transparency, keep the underlying color traceable to the palette.

## Text and annotations

1. Set all titles, axis names, tick labels, colorbar labels and legend text to opaque black (`#000000`). This includes both axes on dual-axis charts. Keep the color of the data in the legend symbols.
2. Keep explanatory text out of the entire exported image. Move subtitles, notes, footnotes, explanations of shaded regions and interpretations to the external figure caption or surrounding prose.
3. Give each legend entry a short, distinct name. Omit numbers, parameters, statistics, scale factors, axis directions and explanations. Define the mapping to numeric identifiers in the external caption.
4. Mark only essential features in the data area. Prefer a distinct pure-red (`#FF0000`) symbol with a short black legend entry. Use `mark_point(ax, x, y, "Minimum")` before building the legend. If a symbol cannot identify the feature clearly, use a minimal pure-red label and matching leader. Keep ordinary series markers in the series colors.
5. Use titles and axis labels only to name the panel or quantity. Retain necessary symbols and units. Move conclusions, reading instructions and section references to the external caption.

Use `save_figure` for every Cube export. Review names for brevity and meaning even when automatic checks pass.

## Chart and layout

Choose the [chart type](references/style-spec.md) that expresses the quantity, state, or relationship the reader needs to compare. Assign categories in palette row order. Use shade 4 for trajectories, shade 2 for bars, and shade 3 for statistical lines. Select scatter shades at the final figure size based on point diameter, overlap, and emphasis. Within one family, use shades 1 and 3 for two ordered groups, 1, 3, and 4 for three, and all four for four. Preserve established color meanings across panels. In mixed figures, style each panel by chart type and keep typography and category assignments consistent throughout.

1. **Include only what the comparison needs.** Draw the data, necessary axis labels, units, ticks, and a legend or colorbar where needed. Include centroids, uncertainty bands, thresholds, endpoints, arrows, or marginal densities only when requested or essential to the comparison.
2. **Place each legend once.** For panels that share a key, center one deduplicated legend above the figure. A separately exported legend can occupy that same position in the final layout. Otherwise, use one complete in-axis legend per panel that needs one, combining entries from both axes of a dual-axis plot. Choose a position clear of the data and adjust wrapping or figure size if needed. A self-explanatory series may omit its legend. Panels using the same continuous scale may share a colorbar.
3. **Aim for about 90% useful canvas coverage.** At publication size, estimate the bounding-box area of the necessary content, including axes, labels, legends, and colorbars, relative to the page. Check whitespace inside the axes and between panels separately. Trim outer margins and excess gaps first. Preserve genuine empty regions, extrema, zero baselines, equal aspect ratios, and comparable scales.
4. **Inspect the exports.** Set `strict_palette=True` when a registered-palette check is requested. For an existing Matplotlib PDF use `validate_figure` for this check. Default to 600 DPI PNG. Choose `dpi` and `formats` for the intended use. Use `color_family` with a named family, custom base color or sequence. Pass `legend_loc=None` to omit an unnecessary legend. View each export at publication size and correct illegible type, overlap, excess margins, or clipping while preserving the data and statistical meaning.

The Matplotlib helpers supplied by `plot_figure` provide marker outlines, dual-axis lines and grouped bars, merged in-axis legends, top shared legends, and checked export. Shared legends require Matplotlib 3.7 or later. Pass every participating axis, including twins, after plotting the data and setting limits. Check the final placement visually.
