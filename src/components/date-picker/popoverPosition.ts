export interface DatePickerPopoverPositionInput {
  triggerLeft: number;
  triggerTop: number;
  triggerBottom: number;
  viewportWidth: number;
  viewportHeight: number;
  preferredWidth?: number;
  estimatedHeight?: number;
  gutter?: number;
}

export interface DatePickerPopoverPosition {
  /** Offset from the trigger container's left edge. */
  left: number;
  width: number;
  maxHeight: number;
  placement: 'below' | 'above';
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Keep the calendar inside the viewport even when its trigger starts well
 * into the screen (for example, after the dashboard's mobile period menu).
 * The returned `left` is relative to the trigger container, which is the
 * popover's offset parent.
 */
export const getDatePickerPopoverPosition = ({
  triggerLeft,
  triggerTop,
  triggerBottom,
  viewportWidth,
  viewportHeight,
  preferredWidth = 320,
  estimatedHeight = 430,
  gutter = 16,
}: DatePickerPopoverPositionInput): DatePickerPopoverPosition => {
  const safeViewportWidth = Math.max(0, viewportWidth);
  const safeViewportHeight = Math.max(0, viewportHeight);
  const safeGutter = Math.max(0, Math.min(gutter, safeViewportWidth / 2));
  const width = Math.min(
    preferredWidth,
    Math.max(0, safeViewportWidth - safeGutter * 2),
  );
  const viewportLeft = clamp(
    triggerLeft,
    safeGutter,
    safeViewportWidth - width - safeGutter,
  );

  const spaceBelow = safeViewportHeight - triggerBottom - safeGutter;
  const spaceAbove = triggerTop - safeGutter;
  const placement =
    spaceBelow < estimatedHeight && spaceAbove > spaceBelow ? 'above' : 'below';
  const availableHeight = placement === 'above' ? spaceAbove : spaceBelow;

  return {
    left: viewportLeft - triggerLeft,
    width,
    maxHeight: Math.max(0, availableHeight),
    placement,
  };
};
