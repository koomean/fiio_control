# JA11 Control design

## Tuning workflow

The editor shows the calculated User 1 response, preamp and five filter bands.
The left column holds the device identity, live readouts and hardware controls.
Narrow screens put the graph first after the device summary. Each filter row
then uses two lines so the numeric controls and gain slider fit without horizontal scrolling.

A numbered point, filter symbol and gain slider share one color. The response
line represents the sum of all five filters and the preamp. A point sits on
that line at its band's frequency. Its tooltip and row report the individual
band gain. The graph expands its vertical scale when necessary and keeps
the scale steady during dragging.

## Local edits and hardware

- The initial Studio curve is an offline example. Changing a local template,
  dragging, typing, undoing, redoing or importing a file edits the draft.
- A successful read replaces the untouched example. When a draft has edits,
  the device values become the comparison reference and Restore JA11 target.
- Preview and Compare activate User 1 temporarily. Compare switches between
  the last device reference and the draft. Save to JA11 sends a separate
  persistent write. A device read can reflect temporary DSP settings.
- The editor waits for a complete preamp and five-band read before enabling
  these actions. It locks during device operations. Invalid fields block
  sending and export until corrected or normalized on blur.
- Device output volume has its own confirmation step for increases over ten
  levels. Changing USB mode or headset control requires reconnecting.
  The active hardware EQ program is independent of the editor.

## Display and input

DM Sans and Noto Sans Thai are served locally. The initial language and theme
follow the browser and system, with manual choices saved locally. The interface
uses a light neutral background or a dark graphite surface, purple actions,
and separate colors backed by text for success, warnings and errors.

The plot uses CSS pixel coordinates for pointer input and resizes with its
container. Left and right arrows change frequency, up and down change gain,
and Shift increases the step. Each slider has a numeric alternative. Touch
gestures outside the plotted points remain available for scrolling.
