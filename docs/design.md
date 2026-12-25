# Design

One set of rules for every page. Apple's Human Interface Guidelines come first; where Apple gives no number, one other system fills the gap, and only one. New work uses only the values here. Older pages move to them as they are changed.

## Spacing

A 4 px base, in the steps IBM Carbon uses:

| px | For |
|---|---|
| 4 | Icon to its label, title to its subtitle |
| 8 | Items in a tight group: chips, dots |
| 12 | Between buttons that touch the same row; inside a list row |
| 16 | Inside cards, panels and lists; between cards |
| 24 | Inside dialogs; between a heading and what is above its group |
| 32 | Between groups |
| 40 | Between sections; the page margin in the vehicle |
| 48 | Above a page's first section |
| 64 | Around a page that holds one thing |
| 80 | Room kept for the dock |

Space inside a thing is never larger than the space around it. 1 and 2 px are for lines and optical fixes only.

## Text

Apple's text styles. Nothing is smaller than 15 px in the vehicle, which is read from farther away than a phone, or 13 px on a phone.

| Style | Size / line | Weight | For |
|---|---|---|---|
| Billboard | 48 / 52 | 700 | The billboard's title |
| Large title | 34 / 41 | 700 | Page titles |
| Title 1 | 28 / 34 | 700 | Dialog digits, big numbers |
| Title 2 | 22 / 28 | 700 | Section headings, dialog titles |
| Title 3 | 20 / 25 | 600 | Primary buttons |
| Body | 17 / 22 | 400, 600 | Everything else; 600 for names and buttons |
| Subheadline | 15 / 20 | 400 | Second lines, times |
| Footnote | 13 / 18 | 400 | Phones only |

Weights are 400, 500, 600 and 700.

## Touch

- Everything that can be tapped is at least 48 × 48, and 56 for a page's main action. The player's buttons are 64 and up.
- What is drawn may be smaller; the area that answers may not.
- 12 px between buttons that have a shape of their own.

## Corners

8 for thumbnails, 16 for posters and rows, 24 for panels, 32 for dialogs, and fully round for buttons and fields. A corner inside another is the outer one less the space between them.

## Page

| | Width | Margin | Columns | Gap |
|---|---|---|---|---|
| Phone | up to 640 | 16 | 4 | 12 |
| Tablet, split screen | 641 to 1000 | 24 | 8 | 16 |
| Vehicle, computer | over 1000 | 40 | 12 | 16 |

One more size: a short screen, 520 px high or less. Pages stop growing at 1360 px; a page of settings or reading at 760 px. Rows of posters show part of the next one.

## Floating panels

- A menu, dialog or notice that holds words has its own dark panel, 90% solid (`--pane`), and its second words are `--fg-on`: that is 4.5:1 even over a white film.
- Blur is decoration. The words read the same with it off.
- A control straight on film or art is an icon with no text. One exception: the buttons of the Join pop-up when its picture fills the screen, each on a dark ground of its own.

## Color and contrast

- Text has at least 4.5:1 against what is really behind it, and icons and control edges 3:1.
- One main button on a page, in white. Red is for removing. Blue is for on, and for focus.
- Color is never the only sign: selected and wrong also change shape or say so.

## Motion

Motion answers a touch and shows where a thing came from. With reduced motion, things fade in place.
