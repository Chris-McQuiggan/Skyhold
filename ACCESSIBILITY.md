# Accessibility

Skyhold is used by a whole household at once, standing at a large wall-mounted touch screen: adults
and children, at arm's length and from across a room, often with wet or busy hands. Accessibility
is part of [the design](docs/skyhold.md), not an add-on.

## What the panel aims for

- **Large targets:** touch targets of at least 64 CSS px with at least 16 px between them
  ([design 8](docs/skyhold.md#8-ui-and-design)).
- **Readable from a distance:** body text at least 24 px, widget headings 48 px or more, and the
  clock and finished timers 160 px or more, readable from about 3 m.
- **Reach:** controls that anyone must be able to use, such as dismissing a notification or
  stopping an alarm, appear in the shared reach zone, which everyone in the household can reach from the floor.
- **Not by colour alone:** status such as transport disruptions and slower commutes is stated in
  words. The colours that carry meaning stay the same under every theme.
- **Visual and audible alerts:** alarms and doorbell interrupts are shown as well as heard,
  because kitchens are noisy and not everyone hears well.
- **High contrast and reduced motion:** both are theme variants. With reduced motion, alerts use a
  steady high-contrast state instead of pulsing, and decorations stand still. Nothing flashes
  faster than three times a second.
- **Labelled controls:** a button that shows only an icon keeps its label as its accessible name,
  and Close and Remove are labelled rather than a bare ✕.
- **Language:** every string is translatable, dates and times follow the locale, and layouts use
  logical CSS properties so right-to-left languages can follow.

## Supported environments

The panel is a touch-first kiosk on a large display with an on-screen keyboard; see
[the environment matrix](docs/environment.md). The admin remote is a web app for current desktop
and mobile browsers on the home network.

## Known limitations

- The panel is designed for touch and pen. It has no screen reader support and is not built for
  keyboard-only or switch use.
- There is no voice control yet. It is planned, through a separate voice assistant.
- Skyhold has not been audited against WCAG. The admin remote labels its form fields and
  respects the browser's reduced-motion setting, but has not been tested with
  assistive technology.
- Sizes are starting values to be tuned on real hardware; see [the status page](docs/status.md).

## Reporting a barrier

If something in Skyhold is hard or impossible for you or someone in your household to use,
[open an issue](https://github.com/Chris-McQuiggan/Skyhold/issues/new/choose) and choose
**Accessibility barrier**. Say what you were trying to do, what got in the way, and the display
or browser you were using.
