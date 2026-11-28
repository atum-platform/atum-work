# Atum Work train, November 28, 2026

Base: `6b2428b30` (`origin/feat/work-runtime-0.1.16`).

| Merge order | PR | Scope | Input tip |
| --- | --- | --- | --- |
| 1 | #14 | Provider autoswitch | `c427cbe07` |
| 2 | #15 | Autoswitch controls and settings | `491268bec` |
| 3 | #16 | Unattended Claude launch | `05ea9e76a` |
| 4 | #19 | Cowork learning, slice 3 | `ab12b0be8` |
| 5 | #20 | Cowork design, slice 6 | `43cb5372e` |
| 6 | #21 | Free provider plans | `3dcd656fe` |
| 7 | #23 | Agent browser relay policy | `c87215c17` |

## Integration decisions

- #14, #15, and #16 merged cleanly.
- #19 shared the launch tool, handler, test harness and budget fixture with #16. Kept the scheduled-owner grant and replay checks for unattended Claude, plus the separate native direct-message grant and thread/message replay checks for learning. Retained the grant type and both sets of handler tests. The launch description keeps the learning key and the fixture uses the base ceiling pending measurement.
- #20 merged the desktop bridge interface by keeping both the optional preview asset for deliverable opens and the learning submission method.
- #21 added an OpenRouter quota message at the same location as the learning messages in ten locale files. Kept both sets of keys and checked each resolved file for valid JSON and duplicate keys.
- #23 added a cloud-browser relay policy beside learning and unattended launch. Kept both MCP attachment tests, both launch replay rules, and both policy fields through the command, projection, launch service and provider session. Unattended Claude and cloud browser relay each skip host MCP credential preparation. The existing learning owner binding and the cloud relay attachment requirement both apply on their respective paths.
