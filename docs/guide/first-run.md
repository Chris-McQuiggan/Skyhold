# Setting up the panel

The first time Skyhold starts, the panel offers **Set up Skyhold**: a few steps done on the screen
itself. Each step is saved as you go. You can put the setup off until the next start, and run it
again at any time from **Settings › System › Run setup again**.

## The steps

1. **Language and time.** Choose the language and the time zone. Dates, times and the keyboard
   layout follow the language.
2. **Where the screen hangs.** Measure and enter the height of the top of the screen above the
   floor, and the height of the screen itself (the picture, not the frame). Skyhold uses these to
   work out who can reach which part of the screen; see [below](#why-skyhold-asks-how-high-the-screen-hangs).
3. **Sound.** Set the **Master** volume and the **Alarms** volume (timers), and try them.
4. **Layout.** Choose the starting layout of the home screen. You can change it at any time.
5. **Settings PIN.** Optionally set a PIN that guards the settings and layout editing, for example
   so children cannot change them. You can skip this and set it later under **Settings ›
   Security**.
6. **Services.** Says how to connect Home Assistant, the message broker and other services. That
   is done from a laptop or phone, on the [admin remote](admin-remote.md), so that passwords and
   keys never have to be typed on the shared screen.

## Why Skyhold asks how high the screen hangs

People of very different heights use the same screen: an adult can reach the top, a small child
only the bottom. Skyhold divides the screen into three **reach zones**:

| Zone    | Who reaches it                           | What goes there                                                    |
| ------- | ---------------------------------------- | ------------------------------------------------------------------ |
| Stretch | Shorter adults only at a stretch         | Things to look at, never to touch: the clock, date and weather     |
| Adult   | Adults comfortably; most children cannot | Apps adults use, settings, and confirmations for protected actions |
| Shared  | Everyone, including young children       | The dock, and every button that stops an alarm or closes a notice  |

So a child can always stop a timer or dismiss the doorbell, and nothing that matters is only at
the top. If your household is unusual, you can move the zone boundaries by hand under
**Settings › Display › Reach zones**.

## Next

The panel now shows the time and the timers, and you can draw. To add weather, calendars, photos,
recipes and the rest, open the [admin remote](admin-remote.md) and
[connect your services](services.md).
