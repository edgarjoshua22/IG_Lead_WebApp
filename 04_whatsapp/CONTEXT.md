# 04_whatsapp — WhatsApp service, brief, end of shift

## Inputs

- Working (this run): Outbox rows (`status=approved`), `data/whatsapp/` (state, `service.log`).
- Reference (every run): `AGENTS.md` "WhatsApp service, /end-shift, 07:00 brief (Phase 5)",
  `_meta/handoff/phase5-runbook.md`, skill `end-shift`.

## Process

1. Service: Task Scheduler `CRM WhatsApp Service` runs `04_whatsapp/whatsapp/service.js --sheet live`
   (installer `_tools/launcher/install-wa.ps1`; restarting it is stop-and-ask).
2. `node 04_whatsapp/whatsapp/ctl.js status | pause | resume`.
3. End of shift: `node 04_whatsapp/whatsapp/end-shift.js --sheet live` (dry-run), show Edgar, then `--apply`.
4. Gate approvals: `node 04_whatsapp/whatsapp/gate.js approve <kind> --sheet live`, only after Edgar's OK.

## Outputs

- Outbox rows, the 07:00 brief, `data/whatsapp/gate-approved.<sheet>.json`.

## Check

`ctl.js status` shows the service alive and no leftover `sending` row (it becomes `check`, never resent).
