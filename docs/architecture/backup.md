# Backup File Format

Used by the admin remote ([ADR-031](../adr/ADR-031-admin-remote.md) decision 9). It implements design 7.4 and the backup rules in
[ADR-014](../adr/ADR-014-credential-storage.md#backup-and-restore). The code is
[`apps/shell/src/backup.ts`](../../apps/shell/src/backup.ts) and
[`apps/shell/src/admin/backup-service.ts`](../../apps/shell/src/admin/backup-service.ts).

## The file

A backup is one gzipped JSON file, named `skyhold-<instance>-<date>.skybackup`, at most 100 MB:

| Field                                               | Holds                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `format`, `version`                                 | `"skyhold-backup"`, `1`                                                                    |
| `createdAt`, `appVersion`, `instanceId`, `hostname` | When and where it was made                                                                 |
| `documents`                                         | The `settings`, `widgets` (layouts) and `photos` database documents, with their versions   |
| `config`                                            | The text of `config.jsonc` (plugin instances and their settings; never secrets), or `null` |
| `sealed`                                            | Only with a backup passphrase, otherwise `null`: see below                                 |

The settings include the order of the Apps menu (`appOrder`) and the dock's apps; the layouts
include the identity of elements that were moved (`instanceId`), which keeps their photo settings
with them.

`sealed` holds credentials (every credential store entry), the settings PIN hash (`pin`) and the
admin account hash (`admin`). It is sealed with a key derived from the passphrase with scrypt
(N = 2^15, r = 8, p = 1, random salt) and AES-256-GCM. The passphrase is never stored.

Never in a backup: web widget partitions (ADR-014), the admin audit log, the plaintext
acknowledgement, running timers, the TLS certificate and `secrets.env`.

## Restoring

1. **Check.** The file must be a backup of a known format. A backup from a newer Skyhold
   version, or holding a document version this build cannot read (ADR-009), is refused.
2. **Passphrase.** If credentials are included, a wrong passphrase stops the restore before
   anything changes. The administrator may restore without credentials instead: the current
   credential store and settings PIN are then left as they are.
3. **Configuration.** The backup's `config.jsonc` must pass the same checks as any save, with this
   hub's own `admin` section in place of the backup's.
4. **Safety copy.** Pending writes are flushed, then the database (through SQLite's backup API),
   `config.jsonc` and the credential store are copied to `restore-backup/<time>/`. The newest two
   copies are kept.
5. **Restore.** The core is stopped so it writes nothing more. The documents are replaced in one
   transaction (a document absent from the backup is removed, so its defaults apply), running
   timers are cleared, `config.jsonc` is written, and credentials are re-encrypted under this
   device's key provider. Then the hub restarts.

Never restored: the `admin` section of `config.jsonc`, the admin account (even though the sealed
part carries its hash, for a restore that does not come from the admin remote), web widget sessions and host files.

**Undo** writes `restore-backup/undo-pending.json`. At the next start, before the database opens,
the shell puts the newest safety copy's files back (removing the database's WAL files, and files
the copy did not have), then deletes the marker.
