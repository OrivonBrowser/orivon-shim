// The support rows of `TouchBar`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The Touch Bar of a Mac'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('works', 'TouchBar', 'Constructs, with its item classes, and shows nothing, as on Linux.', '')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('TouchBar')('works', 'escapeItem', 'Keeps the item given, else `null`, and shows nothing, as on Linux.', ''),
  ...of('TouchBar')('works', 'TouchBarButton TouchBarColorPicker TouchBarGroup TouchBarLabel TouchBarOtherItemsProxy TouchBarPopover ' +
    'TouchBarScrubber TouchBarSegmentedControl TouchBarSlider TouchBarSpacer', 'Construct and keep their options, and show nothing, as on Linux.', ''),
  ...each('TouchBar')('works', 'escapeItem', 'Keeps the item given, else `null`, and shows nothing, as on Linux.', ''),
  ...of('TouchBar')('works', 'TouchBarButton TouchBarColorPicker TouchBarGroup TouchBarLabel TouchBarOtherItemsProxy TouchBarPopover ' +
    'TouchBarScrubber TouchBarSegmentedControl TouchBarSlider TouchBarSpacer', 'Construct and keep their options, and show nothing, as on Linux.', ''),
  ...each('TouchBar')('works', 'escapeItem', 'Keeps the item given, else `null`, and shows nothing, as on Linux.', ''),
  ...of('TouchBar')('works', 'TouchBarButton TouchBarColorPicker TouchBarGroup TouchBarLabel TouchBarOtherItemsProxy TouchBarPopover ' +
    'TouchBarScrubber TouchBarSegmentedControl TouchBarSlider TouchBarSpacer', 'Construct and keep their options, and show nothing, as on Linux.', '')
]
