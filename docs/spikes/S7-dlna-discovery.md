# Spike S7: DLNA Discovery

**Result: pass** with an off-the-shelf renderer (gmediarender) standing in for the DLNA plugin:
Home Assistant (`dlna_dmr`) and Music Assistant both discover and control it, including pause and
resume. The plugin's behaviour inside the hub is covered by its own tests and
[definition of done](../plugins/dlna.md#definition-of-done).

## Results

| Step      | Music Assistant                                                   | Home Assistant `dlna_dmr`                          |
| --------- | ----------------------------------------------------------------- | -------------------------------------------------- |
| Discovery | Automatic, about 90 s (111 s after a restart with the same UUID)  | Offered as "Discovered"; an admin adds it          |
| Play      | `SetAVTransportURI` to Music Assistant's stream server, `PLAYING` | `SetAVTransportURI` with the source URL, `PLAYING` |
| Pause     | `PAUSED_PLAYBACK`, held                                           | `PAUSED_PLAYBACK`, held                            |
| Resume    | `PLAYING`, continuing                                             | `PLAYING`, continuing                              |
| Stop      | Stopped                                                           | `STOPPED`                                          |

What the plugin must handle:

- **Two delivery styles:** Music Assistant streams everything through its own server
  (`http://<host>:8097/flow/...`, long-running), while `dlna_dmr` hands over the source URL, so
  the plugin fetches arbitrary LAN URLs too.
- **Volume mapping** is the renderer's choice; gmediarender's dB curve makes 0.3 very quiet.
- **One renderer appears twice** in Home Assistant, once from each integration.
- **Rediscovery takes about two minutes**, so the plugin keeps a stable UUID and sends SSDP
  `alive` promptly on start.
