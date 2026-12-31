# Cube Plot Style guide

The text and annotation rules below apply to every Cube figure, including custom palettes. Adapt the chart, series colors, dimensions and output format to the data and venue. Preserve accurate scales, units and uncertainty. Use `strict_palette=False` for custom series palettes. Additional subgroups may use interpolated shades. Choose vector PDF when scalable output is appropriate.

Dimensions below are starting values in points at final publication size. Matplotlib scatter area (`s`) is in square points. Adjust comparable panels together.

## Text and annotations

Use opaque black (`#000000`) for figure and panel titles, axis names, ticks, colorbar text and every legend label and title. This applies even when the two axes have different series colors. Match each legend symbol to the plotted series or special mark.

Use names only. Keep units, scientific symbols and numeric tick values on the relevant axes. Remove explanatory subtitles, footnotes, statistical summaries and shaded-region descriptions from the entire image, including the space between panels. Supply this information in the external caption or the accompanying text. Never draw the caption on the canvas.

| Element | On the figure | In the external caption or text |
| --- | --- | --- |
| Panel title | (c) Fidelity | Verification method and section reference |
| Axis name | Fit SLR | Whether higher values are preferable |
| Legend | Mean, Terminal | Exact model identifiers and how the mean was computed |
| Shading | Short keys if needed | Layer ranges and why they were chosen |
| Extremum | Pure-red star with the key Minimum | Exact layer, value and interpretation |

Legend names must be distinct, concise and free of numbers, including numeric model suffixes, mathematical subscripts and multipliers. Choose meaningful names before plotting. If several series would share a name, define distinct aliases and include the complete mapping in the external caption. Keep scale factors with the axis.

Reserve pure red (`#FF0000`) for essential data annotations. Prefer `mark_point(ax, x, y, "Minimum", marker="*")` at an observed point, then call `panel_legend` or `shared_legend`. Repeated marks of the same kind share one key. Use distinct shapes for different meanings. Only when a symbol is insufficient, place a short pure-red identifier at the feature with a pure-red leader if needed. Omit commentary and redundant labels.

## Shared style

Use [palette.json](palette.json) as a starting palette. Custom palettes are supported. The [visual palette](palette.png) shows categorical shades, neutrals, edges, and continuous scales. When revising a figure, map existing color meanings to the corresponding registered families. Legend keys, guides, endpoints, and uncertainty bands inherit the series they describe.

Use a white canvas, a 0.8 pt frame in `#444444`, and outward ticks. Prefer Times New Roman, Times, then DejaVu Serif, with STIX for math. For labels in other scripts, choose an installed font with the necessary glyphs. Start with 10-11 pt axis labels, 8-9 pt tick labels, and an 8 pt legend. In narrow panels, reduce tick count before shrinking the type. Use a short bold 10-12 pt title only when needed to distinguish panels. Keep narrative text outside the plot.

Assign families in this order: red, blue, green, yellow, pink, purple. Choose the shade by chart type. For ordered subgroups within a family, use shades 1 and 3 for two groups, 1, 3, and 4 for three, and 1 through 4 for four. For larger groups use `family_shades(family, count)` and add redundant encodings when neighboring shades are hard to distinguish. Assign colors across the full comparison before drawing individual panels. Keep established semantic contrasts and use a registered continuous scale for continuous quantities.

The palette lists HEX and RGB for every shade. Blue shade 3 is `#5FA6D2`. Blue shades 1 and 2 mix that blue with white in sRGB channels, using 40% and 70% blue respectively. Red and blue shade 4 use the calibrated colors `#76171D` and `#123F64`. For the other families, calculate each channel of shade 4 as twice shade 3 minus shade 2, round to the nearest integer, and clamp to 0-255.

In Matplotlib, `family_shades("blue", 3)` returns blue shades 1, 3, and 4. The line and bar helpers accept `color_family="blue"` and select shades by the total series count. Use `line_kind="process"` for trajectories. Statistical lines default to `line_kind="statistics"`. Custom plots can obtain the same series colors with `series_palette("process")`.

Add a pale grid only where it helps read values: `#D9D9D9`, 0.5 pt, alpha 0.55, behind the data. Bar charts usually need a grid only on the value axis. Use short gray dashes around 1 pt for an equality guide and a fine dotted line around 0.8 pt for a threshold. Put separators at actual group boundaries. Start with solid data lines. A second process or reference may use a (4, 2) dash pattern, dash-dot, or dotted line, with a matching legend key.

Use a white legend background, a thin gray frame, compact spacing, and an initial frame alpha of 0.8. Choose an open part of the panel. Combine both axes and all color and shape encodings in one key. Place a shared legend above the panels and wrap it as needed. If an in-axis legend does not fit, adjust the canvas or the number of legend columns.

## Line charts

Outline ordinary series markers, including nodes, key stages, endpoints and their legend keys. Special annotation symbols stay solid pure red. This also applies to lines in mixed figures. Give filled markers a white outline one sixteenth of the marker diameter in points, with a 0.2 pt minimum. Outline hollow markers in the series color and use that color for the strokes of open symbols such as plus signs and crosses. Leave unmarked reference lines unmarked. For closed Matplotlib markers, use `line_marker_style(color, size, hollow=...)`. Set matching `edgecolors` and `linewidths` on scatter markers overlaid on a trajectory.

- **Processes and trajectories.** Use shade 4 and join observations in their actual order. Start with a 1.25 pt line, ordinary nodes at `s=12`, and key stages at `s=21`. When the endpoint itself is under comparison, a star at `s=38` can identify it. Ordinary nodes may use alpha 0.48 and key stages full opacity. Distinguish processes with circles and squares or hollow and filled symbols. On a dense trajectory, show fewer markers while retaining all observations in the line. Error bars must have a defined statistical meaning and use a thinner stroke in the series color.
- **Statistical comparisons.** Use shade 3. Place markers at observed values, starting with a 2 pt line and 5-6 pt marker diameters. Options include solid lines with squares, dashed lines with triangles, dash-dot lines with circles, and dotted lines with diamonds. Reduce marker size on dense series at final width. Use dual axes only when the quantities require different units. Label the units and merge the legend. Keep limits consistent for the same measure across panels.

## Bar charts

Use equal bar widths within groups and a visible gap between groups. With category spacing of 1, start with a group width of `min(0.82, max(0.50, 0.164 * series_count))` and divide it evenly among the bars. Fill bars and their legend keys directly with shade 2. Draw the outline at about 0.8 pt using 75% of each fill channel. Style neighboring lines according to their own purpose.

Use the outline color for diagonal hatching, crosshatching, or dots. Start at about 0.53 pt for new hatch strokes. When adapting an existing reference style, use two thirds of its original hatch stroke width. Match the legend to the bar pattern, ink, and stroke width. Dense channel comparisons may omit hatching and use alpha 0.6-0.9 for overlapping layers. Preserve the zero baseline for magnitude bars and align zero across scales for positive and negative values.

## Scatter plots

Choose shades using the marker size, overlap, and role at final figure dimensions. Start with shade 3 for ordinary point clouds, shade 2 for dense overlap, shade 1 for background references, and shade 4 for small sparse points or a focal group. Preserve any shade encoding for groups or measured values. Make the assignment across the comparison so a change in panel density does not change a group's meaning. After setting the axes and figure size, use `pts.set_facecolor(scatter_color(pts, "blue"))` and inspect the export.

Start with `s=10-14`, alpha 0.45-0.75, and 0-0.2 pt edges. Use shapes for states and hues for groups. When a center is part of the comparison, use a larger filled marker with a darker edge from the same family. Add marginal densities only when the distribution matters. Start at fill alpha 0.10 with a 1-1.5 pt outline. When comparing coordinates for two states, match their limits and aspect ratio. Draw an equality guide only when equality is the intended reference.

## Heatmaps

Use `RdBu_r` centered on zero for signed quantities, `YlGnBu` for one-sided magnitudes, and `Blues` for ordered blue levels. For density or smooth variation within a family, `density_cmap(family)` interpolates in sRGB from paper white through the four shades. Matrices under comparison share normalization, limits, and units. Mask missing or undefined cells so they remain distinct from measured zeros. By default, show cells without interpolation, cell borders, or value labels. Place the labeled colorbar next to the matrix and choose meaningful ticks. Set cell aspect according to the geometry of the data.

## Qualitative comparisons

Identify the unit of comparison and reading order before choosing paired examples, aligned views at the same scale, a stage sequence, or a diagram. Convey relationships through alignment, matching crops, consistent color meanings, and panel order. Use short panel names where the objects would otherwise be ambiguous. Connect objects only when direction matters and their order alone is insufficient. Distinguish schematics, individual cases, and measurements. Preserve positions when those positions support the comparison.

## Color checks

Use the same sRGB definitions in the plot and legend. Use `ink` for names and ticks, `#FF0000` for essential data annotations, `paper` for the canvas and white marker outlines, `baseline` for zero lines, `frame` for axes, and `guide` for legend edges and comparison lines. Use `muted`, `separator`, and `grid` for the corresponding supporting elements. Bar edges and hatches multiply each fill channel by the palette's `edge_factor`. Trace blended pixels to their base colors, opacity, and antialiasing.

Export with `save_figure`. It normalizes text colors and checks for figure notes, numeric legend entries and common explanatory phrases before writing files. Review the meaning and necessity of each label manually. The standalone PDF checker checks paint colors only.

Use a 600 DPI PNG by default. Choose another `dpi` or `formats` as needed. Set `style_markers=False` to preserve custom marker edges. Set `strict_palette=True` only when registered colors are required. Select formats for the intended use. Color checking requires pypdf. For density fills drawn as discrete patches, pass the scale explicitly, for example `palette_maps=("cube_density_red",)`. Scalar artists with a numeric array supply their colormap automatically. To check an existing vector PDF, run `~/kuromimi/kuromimi check-figure figure.pdf` and add the scale it actually uses, for example `--cmap RdBu_r`. The checker reports unregistered paint colors and unsupported PDF encodings. After updating the palette, regenerate the chart with `python research/cube/render_palette.py`.
