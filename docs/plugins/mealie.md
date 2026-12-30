# Mealie Plugin

The canonical requirements are in [the design](../skyhold.md#82-working-layout); this document
adds provider-specific detail. Keep shared capability contracts provider-neutral; put only this
provider's behaviour here.

## Purpose

[Mealie](https://mealie.io/) is the household's self-hosted recipe manager, meal planner and
shopping list. This plugin brings it to the kitchen screen, so that:

- someone cooking can follow a recipe step by step on the hub, with the ingredients for each step
  and a one-tap timer for steps that take time (design 8.2, the working layout's reference case);
- a recipe left mid-cook comes back at the same step while its timers run, including after a
  restart (design 16);
- today's and this week's meal plan are a tap away;
- Mealie's shopping lists appear in the Lists widget beside other `lists` providers, and a
  recipe's ingredients can be added to one;
- everything else Mealie does (importing, editing, planning) stays available in Mealie's own web
  UI as a web widget.

The Recipe and Lists widgets are native T1 UI bound to the `recipes` and `lists` capabilities
([catalog](../architecture/capabilities.md)), not to Mealie. Another recipe or list provider could
replace this plugin without changing them. Mealie's API, households, labels and permissions stay
in this document.

## Status

Built (v1); see [Implementation notes](#implementation-notes). Minimum Mealie version 3.31.0. D3 is
recorded in [ADR-023](../adr/ADR-023-list-commands.md).

| #   | Decision                                                                                                                                                                                                                                                                                         | Decision (approved)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | The design lists Mealie as a T3 web widget (4.2) but its cooking reference case (8.2) needs things a web view cannot do: the title and current step read-only in the stretch zone, a step-level timer offer, a step snapshot for resuming. Is cooking a native widget, Mealie's web UI, or both? | **Both.** A native T1 **Recipe** widget bound to `recipes` for finding and cooking a recipe, and a `mealie` web widget declaration for everything else (import, edit, meal planning, settings). Only the Recipe widget holds the view and keeps a step snapshot; the web widget follows the general web widget rules (30-minute resume, holds only while playing media). Changes design 4.2 (the T3 row, the hold example and the resume table's "Recipe (Mealie)" row, which becomes "Recipe") and adds a `recipes` note to the catalog |
| D2  | Where timer suggestions come from. Mealie 3.30 added an optional per-step `durationSeconds`, but most existing and imported recipes only say "simmer for 10 minutes" in the text                                                                                                                 | **Structured durations first, with a text fallback.** A step's `durationSeconds` is always offered. Otherwise the plugin offers every duration in the step text, in order and once each, in the recipe's language where a pattern set exists (en-GB in v1); a range ("10–12 minutes") offers the lower bound and shows the range in the label. Switchable per instance; on by default                                                                                                                                                    |
| D3  | The `lists` capability has no write commands yet (design 8.4 defers them to the Lists widget). Mealie's shopping list is mostly useful if items can be ticked and added from the hub                                                                                                             | **Provider-neutral core commands `lists.add`, `lists.check`, `lists.uncheck` and `lists.remove`, UI-only in v1** ([ADR-023](../adr/ADR-023-list-commands.md)). MQTT exposure (for example "add milk" from a Home Assistant automation) is a separate later decision; Home Assistant's own Mealie integration already does that. Updates the v1 exposure table                                                                                                                                                                            |
| D4  | Adding a recipe's ingredients to a shopping list. Generic `lists.add` per item would work, but loses Mealie's link between list items and the recipe (which lets Mealie remove them together and show "for: Chicken pie")                                                                        | **A plugin command, `plugin.mealie.add-recipe-to-list`** (ADR-011), UI-only, offered on the Recipe widget when the recipe's provider is a Mealie instance. Arguments: recipe, list, scale, and the ingredients chosen (default all not ticked in the recipe)                                                                                                                                                                                                                                                                             |
| D5  | What else the hub may change in Mealie                                                                                                                                                                                                                                                           | **Nothing else in v1.** Recipes, meal plans, ratings and "last made" are read-only from the native widgets; changes happen in the `mealie` web widget, signed in as a person, or on a phone                                                                                                                                                                                                                                                                                                                                              |
| D6  | Opening a recipe remotely (for example a Home Assistant automation at 17:30 opening tonight's dinner, or v2 voice "open the pie recipe")                                                                                                                                                         | **Arguments on `widget.open`, not a new command:** `widget: recipe` with `recipe` (a `recipes` id or name) or `meal` (`today:<entryType>`, for example `today:dinner`). Exposure is unchanged (`ui`, `mqtt`); like the zone arguments (design 4.2) this changes arguments only. A name that matches several recipes fails with the candidates, and opens nothing. By voice ([ADR-047](../adr/ADR-047-voice-through-a-plugin.md)) it opens on those that match, to choose from, and `search` is open too                                  |
| D7  | Showing the meal plan in the ambient view                                                                                                                                                                                                                                                        | **Not in v1.** The Recipe widget's home shows today and the week. An ambient "Today's meals" element is [future work](#future-work) and would change design 8.1. Mealie's iCal feed is not used: its link works without authentication, so it is a credential that would sit in a calendar provider's configuration                                                                                                                                                                                                                      |

## Manifest summary

| Field             | Value                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds             | `datasource`, `webwidget`                                                                                                              |
| Provides          | `recipes` (state, queries and images), `lists` (state)                                                                                 |
| Consumes          | None                                                                                                                                   |
| Commands          | `plugin.mealie.add-recipe-to-list` (D4), UI-only                                                                                       |
| Command requests  | None. Timer offers use the `timers.suggest` SDK operation; list changes arrive as core `lists.*` commands routed to the plugin (D3)    |
| Network           | The configured Mealie server only: the REST API for the datasource, and the server's origin for the web widget                         |
| Storage           | Yes: a size-capped recipe image cache, and the last-fetched recipes the Recipe widget has open or kept, so a recipe survives an outage |
| Runtime libraries | None. The SDK's REST client against the Mealie REST API; no Mealie client package                                                      |

Mealie publishes an OpenAPI document but no supported JavaScript client. The plugin uses about
twenty endpoints, so hand-written request functions and types avoid a runtime dependency (design
section 11). Tests check them against the pinned OpenAPI document.

### Web widget declaration

| Field                 | Value                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Default name and icon | Mealie                                                                                                                 |
| Start URL             | The instance's server URL                                                                                              |
| Scope                 | `domain`: the configured Mealie host only ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)), not its subdomains |
| Sign-in               | A person signs in inside the view; the session lives in the instance's `persist:<instanceId>` partition (ADR-014)      |
| Resume window         | 30 minutes, page within scope (design 4.2, web widgets in general)                                                     |
| Hold                  | Only while playing media (the T3 default); no opt-in to holding while open (D1)                                        |
| Pop-ups, downloads    | Denied (ADR-010 default). Recipe import from a URL runs on the Mealie server and needs neither                         |
| Device permissions    | None requested. Mealie's image upload from the camera is not available on the hub                                      |

A recipe's source link (`orgURL`) and video embeds leave the scope and are blocked, as ADR-010
intends; the native Recipe widget shows the source as text.

## Responsibilities

| Concern                                                          | Owner                                                      |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| Talking to Mealie, mapping its data to the schemas               | This plugin                                                |
| Detecting step durations and sending `timers.suggest`            | This plugin, for the step the core says is showing         |
| Recipe image cache and last-fetched recipe cache                 | This plugin                                                |
| Recipes, meal plans and shopping lists                           | Mealie (the hub never holds a copy as its own)             |
| The open recipe, current step, scale and ticked ingredients      | Core, in the Recipe widget's snapshot (`widgets` state)    |
| Timers started from a suggestion, the resume window tied to them | Core timers (design 4.5) and widget resume (design 4.2)    |
| `lists.*` commands, exposure and routing; `widget.open` args     | Core command registry (design 4.1)                         |
| Recipe and Lists widget rendering                                | T1 Recipe and Lists widgets in `apps/ui`                   |
| The `mealie` web view, its scope and its session                 | Shell (generic T3 behaviour; this plugin only declares it) |

## Capabilities

The shared contracts are provider-neutral and are defined in `packages/sdk` when implementation
starts, as `photos` is. This section says what Mealie fills in.

### `recipes`

Published state: the provider's organisers for browsing (categories, tags, tools and cookbooks,
with counts), today's meal plan entries, and features (for example whether step durations are
available, from the server version).

Queries (ADR-020):

| Query            | Purpose                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recipes.search` | [Search](#searching) by words, or by a name as someone would say it, and filters (category, tag, tool, cookbook, favourites, total time up to N minutes), paged and sorted |
| `recipes.get`    | One recipe in full: summary, times, yield, ingredients with sections, steps with sections, notes, nutrition (if shown)                                                     |
| `recipes.plan`   | Meal plan entries for a date range, including whole-week entries                                                                                                           |
| `recipes.recent` | Recently added and recently made recipes, for the widget's home                                                                                                            |

A recipe carries an id, name, description, image refs by size, servings and yield, prep, cook
and total time in seconds, categories, tags and tools. An ingredient carries an optional parsed
quantity, unit and food, a display string, an optional section title, and a stable reference id.
A step carries an id, optional section title, text, the reference ids of the ingredients it uses,
and an optional duration in seconds. Images reach the renderer only through the media path
(ADR-019).

### `lists`

Published state: each Mealie shopping list in the hub user's household, with its items. An item
carries an id, display text, checked state, position, an optional group (Mealie label, for
example "Dairy") with its order, and the names of the recipes it came from. Lists are small, so
they are state rather than queries.

## User experience

### Recipe widget: home and browse

```text
+--------------------------------------------------------------+
| Recipes   Home  Browse  Plan                            [⌕]  |
+--------------------------------------------------------------+
| Today                                                        |
| Dinner   [img] Chicken and leek pie      1 h 20 min          |
| This week                                                    |
| Tue  [img] Fish tacos        Wed  [img] Lentil soup          |
| Recently made                                                |
| [img][img][img][img]                                         |
+--------------------------------------------------------------+
```

- **Home:** today's meal plan, the rest of the week, then recently made and recently added.
- **Browse:** categories, tags, tools and cookbooks as cards; tapping one lists its recipes.
  Favourites as a quick filter. Lists page as they scroll; images load as they come into view.
- **Plan:** the meal plan by day, this week and next, with whole-week entries at the top of the
  week. An entry without a recipe (Mealie allows a title and note only) is shown as text.
- **Search:** one box with the on-screen keyboard; filters for category, tag, tool and "ready in
  30 minutes" (total time). Results show image, name and total time. Every word has to be in the
  recipe, and those with the words in their names come first ([Searching](#searching)).
- **Back** from a recipe leads to the list it was chosen from, and from there home.
- Times use `Intl` duration formatting (ADR-007); layout uses logical CSS properties. Touch
  targets follow the reach-zone sizes (ADR-015).

### Recipe widget: overview

Opening a recipe shows its image, description, yield and times, the full ingredient list, and
**Start cooking**.

- **Servings:** minus and plus buttons scale ingredients from the recipe's servings, or a
  multiplier (½×, 1×, 2×, 3×) when the recipe has no servings number. A meal plan entry's scale
  is the starting value. Only parsed quantities scale; an unparsed ingredient (text only) is shown
  as written, marked "not scaled". Units are never converted.
- **Ingredients** can be ticked as they are got out; ticks are kept in the snapshot.
- **Add to shopping list** (D4) offers the lists, with every ingredient not ticked chosen by
  default.
- **Open in Mealie** opens the `mealie` web widget on that recipe, to edit it.

### Recipe widget: cooking

This is the working layout's reference case (design 8.2):

```text
+--------------------------------------------+   stretch zone (read-only)
|  Chicken and leek pie       Step 4 of 7    |  title and current step
|  Stir in the flour, then the stock ...     |
|- - - - - - - - - - - - - - - - - - - - - - |   adult zone
|  For this step       |  Start 12 min timer |
|  1 tbsp plain flour  |  Start 5 min timer  |
|  300 ml chicken stock|                     |
|  [Back to recipe] [< Previous] [Next step >]|
+--------------------------------------------+
```

- **One step at a time,** in large type, with its section title ("For the pastry") when it has
  one. The title and step text may extend into the stretch zone; every control stays in the adult
  zone (design 8.2). **All steps** shows the full method as a list, tapping a step jumps to it.
- **Fixed navigation:** the step text, timer offers and ingredients each scroll by themselves, so
  Previous and Next step always stay visible. Ingredients are on the left and timers on the right.
  In a short space, such as the shared zone, the step text sits between them instead of above.
- **For this step:** the ingredients the step references in Mealie, scaled. A recipe whose steps
  reference no ingredients shows the full ingredient list here instead, with its ticks.
- **Timer offers:** for each duration in the step (D2), the plugin sends `timers.suggest` and the
  widget shows **Start 12 min timer** for it, in the offers' own space, so there is no **Not
  now**. Start invokes `timer.start` with a label
  from the recipe and step ("Pie · step 4", editable afterwards) and the recipe step as origin.
  A suggestion already started or dismissed for that step is not offered again while the recipe
  stays open. The offer never starts anything by itself (design 4.5).
- **Notes** from the recipe are shown after the last step, and **Done** returns to the overview. The
  step and the ticks are then forgotten, so that the recipe starts afresh the next time.
- **Back to recipe** returns to the overview from any step, and ends the hold. The step is kept, so
  **Start** carries on from it. In a short space it is its icon alone, so the navigation keeps to
  one row.
- **Holding:** while cooking, the widget holds the view (design 4.7; "Recipe is staying open").
  Browsing and the overview hold only while touched within the hold period, like other widgets.

### Holding and resuming

- The resume window is the design's recipe rule: kept until every timer the recipe started has
  finished and been dismissed, and 3 hours have passed since it closed (design 4.2).
- The snapshot holds the provider instance, recipe id, view, current step id and index, scale and
  ticked ingredients, and the list that the recipe was chosen from. It is persisted, so it survives
  a restart (design 16).
- A recipe left in the middle for another one comes back at its step, with its scale and its ticks,
  when it is opened again within 3 hours. The last three are kept.
- Resuming re-fetches the recipe. If Mealie changed it meanwhile, the widget finds the step by id,
  then by index, and says "This recipe changed since you left it". If Mealie is unreachable, the
  plugin's cached copy is shown with its age.

### Lists

The Lists widget is specified with its own work (design 8.4). For Mealie lists:

- Items are grouped by Mealie label in the list's label order, with unlabelled items last;
  checked items collapse to the bottom, as in Mealie.
- An item shows its display text and, small, the recipes it came from.
- Adding an item (`lists.add`) sends the typed text as a note item; Mealie's own food matching is not
  attempted from the hub.
- Changes made elsewhere appear on the next poll (see [Polling](#polling)).

## Commands

### Core commands (D3, D6)

Provider-neutral, approved with D3 and D6 and listed in the design's v1
exposure table ([design 4.1](../skyhold.md#41-state-and-commands)); the `lists.*` contract is
[ADR-023](../adr/ADR-023-list-commands.md). The core routes a `lists.*` command to the provider
of that list's id. What can be done with recipes by voice is in
[the Seneschal plugin](seneschal.md#recipes).

| Command                        | Arguments                                         | Exposure                                      | Behaviour                                                              |
| ------------------------------ | ------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| `lists.add`                    | `list`, `text`                                    | `ui`                                          | Adds an unchecked item at the end of the list                          |
| `lists.check`, `lists.uncheck` | `list`, `item`                                    | `ui`                                          | Sets the item's checked state                                          |
| `lists.remove`                 | `list`, `item`                                    | `ui`                                          | Deletes the item                                                       |
| `widget.open` (arguments)      | `type: recipes`, and `recipe`, `meal` or `search` | `ui`, `mqtt`, `voice`; `search` not over MQTT | Opens the Recipe widget on that recipe (D6), or on what a search finds |

### Plugin command (D4)

| Command                            | Arguments                                                    | Exposure | Behaviour                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------ |
| `plugin.mealie.add-recipe-to-list` | `instanceId`, `recipe`, `list`, `scale`, `ingredients` (ids) | `ui`     | Adds the chosen ingredients, scaled, to the list with Mealie's recipe reference, merging with existing items |

- Ids carry the instance prefix (ADR-020); a command naming ids from two instances is refused.
- None needs local confirmation: they change a shopping list or what is on screen.

## Configuration

### Plugin instance

Per plugin instance (stored in `instanceSettings`). The API token is a credential: stored under
ADR-014, sent only in `hello`, and never logged.

Required:

- **Server URL**, for example `https://recipes.example.lan`. The plugin appends `/api`; the web
  widget opens the URL itself.
- **API token** (credential), created while signed in as the hub user in Mealie under the user
  profile's API tokens page (`/user/profile/api-tokens`).

Optional:

- **Recipes from:** the whole group (default) or only the hub user's household.
- **Shopping lists shown:** all lists in the household (default) or chosen lists.
- **Timer suggestions from step text** (D2): default on.
- **Image cache size** (default 200 MB).
- **Refresh interval** for organisers and the meal plan (default 15 minutes).

### Recommended Mealie setup

Documented in the setup wizard; these are changes the administrator makes in Mealie, not Skyhold.

- **A dedicated Mealie user for the hub,** in the family's household, so its meal plan and
  shopping lists are the family's. Mealie has no read-only API tokens: a token can do everything
  its user can, including editing and deleting recipes. Give the hub user none of the extra
  permissions (**admin**, **can invite**, **can manage**, **can manage household**, **can
  organize**). The plugin uses only the reads and shopping list writes listed below.
- **People sign in to the `mealie` web widget as themselves** when they edit, so changes are
  theirs in Mealie's history. Its session stays in that widget's partition; the plugin's API
  token is not used there.
- **Step durations:** filling in a step's duration in Mealie gives exact timer
  offers; the text fallback (D2) covers the rest.
- **Ingredient references:** linking ingredients to steps in Mealie's editor fills **For this
  step**. Recipes without links still work.

## Integration

### API

Mealie REST API, authenticated with `Authorization: Bearer <token>`. Official references:
[API usage](https://mealie.io/documentation/getting-started/api-usage/) (tokens, pagination,
`queryFilter`, ordering), the running server's `/docs` (interactive) and `/openapi.json`, and the
[release notes](https://github.com/mealie-recipes/mealie/releases).

**Supported versions.** Minimum Mealie **3.31.0**. It includes step durations and whole-week meal plan entries (3.30.0) and the
household check on shopping list writes and the `cookTime` change (3.31.0), so the plugin needs no
paths for older behaviour. The plugin reads `GET /api/app/about` at startup and reports `down`
with a reason below the minimum; a development build reporting `nightly` is accepted, with a
health note for the administrator only. Tests record responses from 3.31.0. Endpoints and fields below were
checked against the OpenAPI document of the Mealie demo server (a nightly build after 3.31.0); recheck them
against the pinned version.

Release notes that affect the plugin:

- 3.31.0 removes `cookTime` from recipe responses (moved to `performTime`). The plugin reads only
  the structured `*TimeSeconds` fields (3.29.0) and falls back to the text fields when they are
  null.
- 3.31.0 rejects shopping list writes to another household's list; the plugin writes only to lists
  of the hub user's household.
- 3.25.0 changed session token refresh; long-lived API tokens are not affected.

| Purpose                     | Endpoint                                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reachability and version    | `GET /api/app/about`                                                                                                                                                      |
| Identity and household      | `GET /api/users/self` (household, permissions), `GET /api/households/self`                                                                                                |
| Organisers                  | `GET /api/organizers/categories`, `/tags`, `/tools`; `GET /api/households/cookbooks`                                                                                      |
| Search and lists of recipes | `GET /api/recipes` (`search`, `categories`, `tags`, `tools`, `cookbook`, `queryFilter`, `orderBy`, `page`, `perPage`). [Searching](#searching) says when `search` is used |
| Favourites                  | `GET /api/users/self/favorites`                                                                                                                                           |
| One recipe                  | `GET /api/recipes/{slug}` (accepts the slug or id)                                                                                                                        |
| Meal plan                   | `GET /api/households/mealplans` (`start_date`, `end_date`, `include_week_entries`), `GET /api/households/mealplans/today`                                                 |
| Images                      | `GET /api/media/recipes/{recipe_id}/images/{tiny-original.webp\|min-original.webp\|original.webp}`                                                                        |
| Shopping lists              | `GET /api/households/shopping/lists`, `GET /api/households/shopping/lists/{id}` (items and label settings)                                                                |
| Item changes (D3)           | `POST /api/households/shopping/items`, `PUT /api/households/shopping/items/{id}`, `DELETE /api/households/shopping/items/{id}`                                            |
| Add a recipe (D4)           | `POST /api/households/shopping/lists/{id}/recipe` (`recipeId`, `recipeIncrementQuantity`, `recipeIngredients`)                                                            |

### Mapping

- **Ids:** recipe ids are Mealie recipe UUIDs; the slug is kept for display and for
  `GET /api/recipes/{slug}`. Step ids are Mealie `RecipeStep.id`; ingredient reference ids are
  `RecipeIngredient.referenceId`, which steps cite in `ingredientReferences`.
- **Images:** refs are `<recipeId>:<size>`, mapping `small`, `screen` and `full` to
  `tiny-original.webp`, `min-original.webp` and `original.webp`. Confirm their pixel sizes when
  implementing. The image endpoint may answer without authentication; the plugin does not rely on
  that and sends the token. No Mealie URL reaches the renderer.
- **Times:** `prepTimeSeconds`, `performTimeSeconds` (cook) and `totalTimeSeconds`; when null, the
  text field is passed through as a display string.
- **Steps:** `title` is a section heading, `text` is Markdown and is rendered as limited Markdown
  (paragraphs, emphasis, lists; no images, links shown as text, no HTML). `durationSeconds` feeds
  timer suggestions (D2).
- **Ingredients:** `display` is the unscaled text; `quantity`, `unit` and `food` are used for
  scaling when `quantity` is present. `title` starts a section. `note` and `originalText` are kept
  for unparsed ingredients.
- **Meal plan:** `date`, `endDate` (whole-week entries), `entryType` (breakfast, lunch, dinner,
  side, snack, drink, dessert), `recipe` or `title` and `text`, and `recipeScale`. Dates are plain
  dates in the household's calendar, handled as `Temporal.PlainDate`.
- **Lists:** `ShoppingListOut.listItems` with `display`, `checked`, `position`, `label` and
  `recipeReferences`; label order from `labelSettings`.

### Searching

Mealie's own `search` finds the recipes with **any** of the words, and only as they are written: "leek pie" finds
every pie, and "leeks" not the leek pie. With PostgreSQL it also finds what is spelled much alike. So the plugin
looks for each word by itself, with `queryFilter`:

- **Every word has to be in the recipe,** for one or several of a thing: "leeks" finds "leek", and "lasagna"
  "lasagne".
- **Names come first,** then recipes that have the words in the description, the tags and categories, or the
  ingredients. A recipe may have one word here and another there: "vegetarian lasagne" finds a lasagne that is
  tagged Vegetarian.
- **When no name has the words,** names that are spelled much alike come first.
- **Short words,** of up to three letters, have to be words by themselves: "pea" is not looked for in "peanut",
  nor in a description at all. A longer word may be part of one, as in "cheesecake".
- **At most four words** are looked for, two of them short, so that the request does not get longer than a proxy in
  front of Mealie takes (8,000 characters is usual).
- **Words in other than Latin letters** go to Mealie's own search.

A search for a **name,** as when someone says which recipe to open, looks at names only.

### Timer suggestions

The core tells the plugin which recipe step is showing (an SDK notification from the Recipe
widget, through the core). The plugin then sends a `timers.suggest` for each duration of that
step:

1. `durationSeconds`, when present (the only offer);
2. otherwise, with the text fallback on, every duration found in the step text by the
   language's pattern set, in order and without repeats: a number or range followed by a unit
   word (seconds, minutes, hours and their abbreviations, including "1½ hours" and "an hour").
   A duration over 24 hours is not offered. With several, each label is numbered ("Pie · 3 (2)").

The Recipe widget shows the offers in their own space under the step, so there is no **Not now**;
an offer not taken is forgotten after 6 hours (core).

The suggestion carries the duration, a label and the origin (instance, recipe id, step id). Tests
cover the pattern set with real step texts from real recipes, without personal data.

### Polling

Mealie has no event stream a client can subscribe to; its notifiers and webhooks are outgoing
pushes configured in Mealie. The plugin polls:

- shopping lists every 30 seconds while a Lists widget showing them is open, and every 5 minutes
  otherwise;
- organisers and the meal plan on the refresh interval, and at midnight in the hub's time zone;
- an open recipe on resume, and when the widget asks to refresh it.

Before changing an item, the plugin fetches it again and writes back its current fields with only
the change applied, because Mealie's item update replaces the whole item; a phone editing the
same item at the same moment can still win.

### Data flow

Mealie → plugin (fetch, caches) → SDK boundary → core (validation, commands, snapshots) →
Recipe and Lists widgets. Organisers, today's plan and lists flow as `state.update`; search,
recipes and the plan as `capability.query` (ADR-020); images through the media path (ADR-019);
timer offers as `timers.suggest`. List changes flow back as `command.invoke` from the core to the
plugin. The `mealie` web widget talks to Mealie directly in its own view and partition, without
the plugin.

## Privacy

- Recipes and meal plans are household data visible to anyone at the screen; shopping lists are
  too. What the hub sees is limited to the hub user's group and household.
- Over MQTT nothing from Mealie is published. Timers started from a recipe are published like any
  timer (design 4.5), so their label ("Pie · step 4") is visible to MQTT consumers.
- The image and recipe caches live in the instance data directory, are size-capped, and are
  cleared when the instance is removed. Backups do not include them.
- Logs record endpoints, ids and timings, never recipe text, list items or the token.

## Connection probe

**Test connection** sends one `GET <url>/api/users/self` with the API token as a bearer token,
which returns the hub user's own profile when the token is accepted. HTTP 401 or 403 means the
token was refused; HTTP 404 usually means the URL does not point at Mealie. It reads no recipes or
lists.

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design 5.4](../skyhold.md#54-protocol-and-supervision)).

| State      | Examples                                                                                 | Behaviour                                                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | Mealie unreachable or restarting; slow responses; a list write refused                   | A recipe being cooked stays usable from the cache, with its timers; browsing and search fail softly with "Mealie unavailable"; lists show last-known items with their age and editing disabled; retries with backoff               |
| `down`     | Token rejected (401) or revoked; unsupported server version; repeated connection failure | Reports `down` with a reason. The Recipe widget shows the reason and, for an auth failure, where to replace the token; a recipe already open stays readable from the cache. An auth failure does not retry until the token changes |

- Running timers are core timers and are unaffected by any plugin state.
- A recipe deleted in Mealie while kept resumes from the cache once, marked "No longer in Mealie",
  and is then forgotten.
- A list change Mealie rejects is undone in the widget with a short message; nothing is retried
  automatically.
- The `mealie` web widget fails independently, as any T3 view (design 9).

## Implementation notes

Checked against a fake server only (not yet against a real Mealie server):

- **Step shown → timer offer.** The Recipe widget tells the provider which step is showing with
  the capability query `recipes.showing` (`recipe`, `step`), which returns nothing; the plugin
  answers by sending `timers.suggest`. The core keeps offers at `timers.suggestions`, and
  **Start** is the UI-only `timer.suggestion.accept`, which starts the timer with the widget and
  step as origin ([core contracts](../../packages/core/README.md#timers)).
- **Names for timers.** On a satellite's list in Home Assistant (ADR-049), a recipe's timer goes by the recipe's name
  alone, because Home Assistant finds a timer only by its whole name: "how long is left on the fish pie timer?"
- **Labels.** A timer offer's label is the recipe name, shortened to fit, and the step number
  ("Chicken and leek pie · 2"), with the range for a text range ("… · 3 · 10–12 min").
- **List polling.** Every 5 minutes, and every 30 seconds for 10 minutes after a list change made
  from the hub. The core has no signal yet for "a Lists widget is open", so that rule from
  [Polling](#polling) is approximated this way.
- **Recently made** uses `orderBy=lastMade` with `queryFilter=lastMade IS NOT NULL`, and
  **ready in 30 minutes** uses `queryFilter=totalTimeSeconds > 0 AND totalTimeSeconds <= 1800`.
  Both filters are to be checked against the pinned server: `lastMade` and `totalTimeSeconds`
  are not in the `RecipeSummary` schema, so they rely on Mealie filtering on model columns.
- **Adding an item** sends `shoppingListId`, `note`, `checked` and `position`; Mealie's default
  quantity applies. Check how a note item displays on a real server.
- **Web widget and Open in Mealie .** The `mealie` declaration as above, with the
  media bridge on. **Open in Mealie** is the UI-only `web.open-item`: the core asks the plugin for
  the recipe's page (`web.page`), checks it against the declared scope and opens the web app there,
  beside the recipe where there is room. The recipe page is `/g/<group>/r/<slug>`, with the group
  from `GET /api/users/self`; to be checked against a real server.
- **Title and step in the stretch zone .** Shown there while the widget has grown
  into it by 160 px or more: expanded, with nothing showing in the stretch zone, or in the working
  layout. A step too long to read there
  is also below, whole and scrollable, with the controls.
- Search and **Add** use the on-screen keyboard.
- `test/fixtures/openapi-subset.json` records the fields of the Mealie schemas the plugin uses,
  from the demo server's OpenAPI document (a nightly build after 3.31.0), and the tests check
  the fake server's data and the plugin's writes against it.

## Future work

- An ambient "Today's meals" element (D7), changing design 8.1.
- Marking a recipe as made (`PATCH /api/recipes/{slug}/last-made`) and rating it, as plugin
  commands under ADR-011.
- Adding meal plan entries from the hub.
- Voice: "next step", "start the timer", "open tonight's dinner"
  ([Seneschal plugin](seneschal.md)).
- Timer text patterns for more languages, with the locales the UI ships.
- MQTT exposure for `lists.add`, if wanted (D3).

## Definition of done

- [x] Decisions D1 to D7 settled; the design (4.1 command list and exposure table, 4.2 tiers,
      hold and resume table, 8.4 lists) and the capability catalog updated.
- [x] Plugin document approved; ADR-023 accepted.
- [x] `recipes` and `lists` schemas, queries and validators in `packages/sdk`; the `lists.*`
      commands in the core registry.
- [x] Connects with an API token, requires Mealie 3.31.0 or later, and reports `down` with a
      reason for a rejected token or an unsupported server.
- [ ] The Recipe widget shows today's and the week's meal plan, browses organisers and cookbooks,
      searches with filters, and opens recipes with images through the media path.
- [ ] Cooking shows one step at a time with its ingredients, scaled; the title and step extend
      into the stretch zone while every control stays in the adult zone.
- [x] A step with `durationSeconds`, or one clear duration in its text, offers a timer that starts
      only on **Start**, with the recipe step as origin.
- [ ] A recipe closed or replaced mid-cook reopens at the same step while its timers run,
      including after a restart, and is forgotten 3 hours after its timers are dismissed.
- [ ] With Mealie stopped, a recipe being cooked stays readable and its timers run; the widget
      recovers by itself when Mealie returns.
- [ ] Mealie shopping lists appear in the Lists widget grouped by label; items can be
      added, ticked and removed, and changes from a phone appear within the poll interval.
- [x] **Add to shopping list** adds a recipe's chosen ingredients with Mealie's recipe reference.
- [ ] The `mealie` web widget opens the server within its `domain` scope, keeps a person's
      sign-in in its partition, and does not hold the view.
- [x] `widget.open` with `meal: today:dinner` opens tonight's recipe from MQTT.
- [ ] The token never reaches the renderer or the logs; no Mealie URL reaches the renderer.
- [ ] Tests run against a fake Mealie server built from recorded responses of the pinned version,
      with no real tokens or personal recipes in fixtures. (A fake server exists; its data is
      written to the schema, not recorded from 3.31.0.)
- [ ] Checked against a real Mealie instance, writing only to a shopping list chosen for testing.
