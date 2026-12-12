# ADR-041: Plugin Data Is Untrusted

## Status

Accepted

Date: 2026-12-12

## Context

Plugins are code the core does not control (ADR-002, ADR-035), and most relay data from services
the household does not control either: a podcast feed's description, a recipe someone pasted into
Mealie, a calendar invitation from outside the home. A plugin that is buggy, out of date,
compromised or simply faithful to a hostile upstream can send anything across the SDK boundary.

Much of the boundary already treats it that way:

- capability state (`checkCapabilityData`) and query results (ADR-020) are checked before the core
  stores or forwards them;
- media reaches the renderer only as core-issued `/_media/` URLs for refs seen in validated data,
  never as provider URLs (ADR-019);
- the core checks web widget declarations again (`sanitizeWebWidgets`, ADR-033) and manifests
  (ADR-035);
- plugin commands run only under explicit per-instance grants (ADR-002);
- the renderer shows provider text with Vue text interpolation; nothing uses `v-html`.

The checks are uneven, though, and nothing states the rule they follow:

- `weather.current`, `weather.forecast`, `calendar.events`, `presence` and `travel.time` check
  only the top-level shape: the contents of forecast hours, calendar events and destinations are
  not checked. A capability with no case passes unchecked (`default: return null`).
- Strings are rarely bounded, and nowhere checked for content: control characters, unbounded
  lengths and text direction overrides pass through.
- Where provider text may contain HTML, it was reduced to text with patterns, not a parser
  (CodeQL alerts 19 to 21, fixed alongside this ADR).
- Nothing stops a later change from rendering provider text as HTML.

## Decision

Everything that crosses the SDK boundary from a plugin is untrusted input, handled like a response
from an external API or a person's typing: validated and normalised where it enters, and rendered
by the UI only in ways that cannot be interpreted.

### 1. The boundary

The trust boundary is the SDK boundary. Untrusted: `hello` and its declarations, `state.update`,
query results, `timers.suggest`, `command.invoke` requests, `health` reasons, `log` entries, and
`probe`, `signIn` and `lookup` results. The SDK's own helpers inside a plugin are a convenience,
not a guarantee: the core checks again.

### 2. The core validates completely, before storing or forwarding

- **Every field is checked**, at every depth, against the capability or operation's schema in
  `packages/sdk`: type, allowed values, and an upper bound on every string and array.
- **Unknown fields are dropped**, not passed through, so a consumer sees only what the contract
  defines.
- **An unknown capability or operation is refused**, never passed unchecked.
- **Failure is soft** (design 9). An optional field whose value fails its check is dropped, with
  everything inside it, and the rest is kept; the core logs the field's path, never its value.
  A required value that fails refuses the update as a whole. The last good data then stays,
  marked stale so consumers show its age, and the instance shows as `degraded` in Settings ›
  Status and on the admin remote, naming the capability, until it sends data that is accepted.
  One bad item does not take down a widget.
- **One validator.** Each capability's spec in `packages/sdk` is the only check of its data: it
  carries types, formats, number ranges, list bounds and cross-field rules (`refine`), and the
  core both checks and projects through it in one pass. There is no separate structural check
  that could disagree with it, so the same bad value is dropped or refused the same way
  everywhere. The SDK's `check…State` and `check…Result` functions run that spec, so a plugin can
  run the same checks on itself in its tests, as ADR-020 already does for queries.

### 3. Text is normalised in the core

Every provider string is normalised before it is stored:

- NFC normalisation;
- C0 and C1 control characters removed, except newline and tab where the field allows multiple
  lines;
- the field's length bound applied (cut, not refused, for display text; refused for ids and refs).

Text direction controls are kept, because right-to-left text can need them, but they are
balanced: a closer without an opener is dropped, and anything left open is closed at the end of
the string. A provider string therefore cannot change the direction of the text around it,
including where the UI splices it into a translated sentence, where there is no element to
isolate (section 5).

### 4. Every text field has one declared format

The schema names each text field's format; plain text is the default:

| Format           | Meaning                                                                                                                                                                                                                                   | Example                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Plain text       | Shown exactly as written. Characters such as `<` and `&` are just characters                                                                                                                                                              | Titles, descriptions, names            |
| Limited Markdown | Paragraphs, emphasis and lists only, for named fields; parsed by the consumer into structure                                                                                                                                              | Recipe steps (`recipes`)               |
| Checked value    | A format with its own check, passed on unaltered, and dropped (optional) or refused (required) when it fails: an id, cursor or media ref, a date or time of a stated kind, a colour, a language or a time zone. Never a URL or credential | Ids, `MediaRef` (ADR-019), `updatedAt` |
| Enum value       | One of the field's own values, listed in its spec and checked against its type by the compiler                                                                                                                                            | `kind`, `state`, `status`              |
| URL              | Only where a contract defines one, checked against that contract (web widget scope, ADR-010)                                                                                                                                              | Web widget start URLs                  |

HTML is never a format. A provider that receives HTML converts it to plain text or limited
Markdown itself, with an HTML parser, not patterns (Audiobookshelf uses `htmlparser2`).

### 5. The UI renders, never interprets

- Provider text is rendered as text only: no `v-html`, `innerHTML` or `insertAdjacentHTML`,
  enforced by ESLint (`vue/no-v-html` and a restricted-property rule).
- Limited Markdown is parsed by the UI into its own structure. Any HTML inside it is reduced to
  text with the browser's `DOMParser`, which is inert, and script, style and template content is
  dropped.
- Provider strings are never used as URLs, except the core's `/_media/` URLs and web widget URLs
  the core has checked.
- Provider text in its own inline element is isolated for direction (`unicode-bidi: isolate`, in
  ui-kit's `isolate.css`), so right-to-left text cannot reorder the UI around it. Text spliced
  into a translated sentence relies on the core's balancing (section 3).

### 6. Rollout

Each step is its own change, with tests:

1. The ESLint rules in section 5. They match current practice, so they should need no other change.
2. Unknown capabilities refused; full schemas for `weather.current`, `weather.forecast`,
   `calendar.events`, `presence` and `travel.time`, with bounds on every string and array.
3. Unknown fields dropped and text normalised (section 3) in the capability store and query path,
   for every capability.
4. Format annotations on text fields (section 4) in the SDK schemas and the capability catalog,
   and direction isolation in the shared UI components that show provider text.

## Consequences

### Benefits

- One rule for every boundary: plugin data gets the same treatment as MQTT messages, admin input
  and external APIs.
- A plugin's mistakes, or a hostile upstream, are contained at the core, and they show as a
  `degraded` instance with stale data instead of as odd behaviour in a widget.
- Widgets can rely on the contract: bounded, normalised, and in a known format.

### Costs

- Full schemas take work for the older capabilities, and every new field needs a bound and a format.
- Normalising every string costs some CPU per update. Updates are small and infrequent, so this
  should not be noticeable, but the Pi 5 should be checked during qualification.
- Dropping unknown fields means a plugin cannot use a field before the SDK defines it.
  This is intended: capability contracts are versioned (design 5.3).

## Alternatives Considered

### Sanitize in the UI only

Rely on Vue's text rendering and check nothing else. This leaves the core storing and forwarding
unbounded, unchecked data to MQTT, logs and other consumers, and every widget would have to be
careful on its own.

### A general HTML sanitizer (`sanitize-html`, DOMPurify)

These keep a safe subset of HTML. Skyhold shows no provider HTML at all, so it needs text, not
safer HTML. They would also add a much larger dependency tree than the problem needs (design 11).
A parser where HTML arrives (`htmlparser2` in a plugin, `DOMParser` in the UI) reduces it to text
directly.

### Strip text direction controls in the core

This would break legitimate right-to-left text. Balancing them confines them to the string
without changing what the string says.

### Isolate in the UI only

The first draft of this ADR relied on the UI alone. Much provider text reaches the screen as a
value in a translated sentence (vue-i18n interpolation), where no element surrounds it, so an
unbalanced override could still leak into the sentence. Balancing in the core covers every
consumer, including MQTT and the admin remote.
