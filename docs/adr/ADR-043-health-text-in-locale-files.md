# ADR-043: Health text in locale files

## Status

Accepted

Date: 2026-12-23

## Context

The design requires every UI string to go through vue-i18n, without concatenation. Health items
carried one English sentence, built by the core, the shell or a plugin, and the panel and the
admin remote showed it as it was. On a German panel a configuration problem, a store warning or a
plugin that could not sign in was still in English. A message assembled from parts could not be
reordered for another language either.

The same text goes to the hub log. The log stays in English so that anyone supporting the hub
can read it. Administrators may later upload their own language packs, and a pack must not change
what the log says.

Plugins are third-party code. What they send is untrusted (ADR-041), and many will report a
raised error as their reason rather than a prepared message.

## Decision

- **Messages, not sentences:** a health item carries messages. Each is a key with named params,
  and a param is a value as written, a nested message, or a list that the reader's locale joins.
  Setting names, paths, config values, versions and technical detail are shown as written.
- **Locale files for people:** the hub's health text has one locale file per language, owned by
  the core and read by the panel and the admin remote. Every locale has the same keys and
  placeholders, and messages use named placeholders only.
- **One shipped English text, for people and the log:** the log, and the English reason kept on
  each item, are worded from the shipped en-GB file. A language pack never replaces a shipped
  file. It is kept apart and laid over the shipped files for what people see, so the log reads
  the same on every hub while each English text is written once.
- **Plugins send reasons through the SDK:** a reason is a key, params and its English text. The
  SDK offers the hub's shared reasons (unavailable, reconnecting, a rejected or missing key or
  token, an unsupported version, unusable settings), which the hub translates. A plugin may also
  use its own keys, translated by its own locale files. A report may hold a few reasons, shown a
  line each.
- **English is always the fallback:** a raised error is a valid reason, and its message is the
  text. When no locale has the key, people see the text, and the log always records it. The host
  checks keys, params and text, and drops any reason that does not pass in favour of the English.
- **The admin remote's own text** follows the same rule: an operation error, a credential store
  notice, an update problem or a backup restore error is a message. Its English, which the audit
  log and the hub log record, comes from a shipped file of the hub's own that the admin console
  reads too. The admin server's protocol errors are worded by their error code.
- **Schema errors** name the keyword that failed and what it asked for, so validation problems
  can be shown in any language. English messages stay for logs and plugin authors.

## Consequences

### Benefits

- Configuration, health and plugin problems are shown in the reader's language, in the word
  order that language chooses.
- A plugin that only throws errors still explains itself, and one that uses the shared reasons is
  translated without shipping any text of its own.
- Language packs can change what people see without changing what support reads in the log, and
  English is written once.

### Costs

- Language packs, when they come, must be stored apart from the shipped files and never written
  over them.
- A new hub message needs a key in every locale file. Tests check that they agree, and that every
  key the hub names is in its shipped file.
- The bundled plugins' own reasons have keys but no translations yet, so those reasons show in
  English until the plugins ship locale files.
- Technical detail inside a message (an error from a service, a manifest problem, a system error
  code) stays in English.
- The audit log and the hub log stay in English by design, including the detail an audit record
  shows on the Security page.

## Alternatives Considered

### A separate English catalogue for the log

It guards the log against a language pack that replaces the shipped English. Keeping packs apart
from the shipped files guards it as well, without writing every English text twice and keeping
the copies in step.

### Translate the English sentence in the UI

Matching sentences after the fact breaks as soon as a value is inside one, and cannot reorder
parts.

### Let plugins send keys only

A plugin's raised errors and older plugins would then show nothing useful. Keeping the English
text with every reason means something readable is always shown.
