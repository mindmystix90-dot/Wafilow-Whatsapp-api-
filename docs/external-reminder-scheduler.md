# External Reminder & Scheduled Follow-Up Scheduler Setup (Vercel Hobby Compatible)

Wafilow processes due CRM reminders, scheduled WhatsApp follow-up messages, and time-based CRM automations via the database-backed endpoint `/api/cron/reminders`.

Because Vercel Hobby does not permit built-in cron expressions running more frequently than once per day (`*/5 * * * *`), `vercel.json` does not define a Vercel Cron entry. Instead, trigger the endpoint every **5 minutes** from an external HTTPS scheduler such as **cron-job.org**.

---

## 1. Prerequisites

1. Generate a strong random secret (for example, `openssl rand -hex 32`).
2. Set `CRON_SECRET` in your Vercel project **Environment Variables** (Production scope) and redeploy if needed.
3. Never place `CRON_SECRET` in the URL, query parameters, logs, or client-side (`NEXT_PUBLIC_*`) variables.

---

## 2. cron-job.org Configuration

Create a new Cronjob in **cron-job.org** with these exact settings:

| Setting | Value |
|---|---|
| **Title** | `Wafilow Reminders & Scheduled WhatsApp Worker` |
| **URL** | `https://www.wafilow.in/api/cron/reminders` |
| **Execution schedule** | Every **5 minutes** (`*/5 * * * *`) |
| **Request method** | `GET` (or `POST` — both are supported; `GET` is recommended) |
| **Timeout** | `30` seconds |

### Advanced -> Headers

Add a custom HTTP request header:

| Header Name | Header Value |
|---|---|
| `Authorization` | `Bearer YOUR_CRON_SECRET` |

> **Important security rule:** Always send `CRON_SECRET` inside the `Authorization: Bearer ...` header over HTTPS. Do **not** append `?secret=...` or `?token=...` to the URL.

---

## 3. Expected Responses

### Authorized success (`HTTP 200 OK`)

```json
{
  "success": true,
  "executedAt": "2026-12-16T09:10:00.000Z",
  "reminders": {
    "scanned": 2,
    "claimed": 2,
    "delivered": 2,
    "failed": 0,
    "skipped": 0
  },
  "scheduledMessages": {
    "scanned": 1,
    "claimed": 1,
    "sent": 1,
    "failed": 0,
    "skipped": 0
  },
  "crmAutomations": {
    "overdueTriggered": 0,
    "inactiveTriggered": 0
  }
}
```

If an overlapping trigger hits the same worker instance while a sweep is still running, the endpoint returns `200 OK` with `"overlapSkipped": true` and zero counts, preventing duplicate delivery without tripping external failure alerts. Database-level atomic locking (`processingLockAt`) also prevents duplicate deliveries across separate serverless instances.

### Error & auth status codes

| HTTP Status | Meaning | Action |
|---|---|---|
| `401 Unauthorized` | Missing, malformed, or wrong `Authorization: Bearer ...` header | Verify the exact `Bearer <CRON_SECRET>` header in cron-job.org |
| `503 Service Unavailable` | `CRON_SECRET` is missing/empty on the Vercel deployment | Add `CRON_SECRET` in Vercel Environment Variables and redeploy |
| `500 Internal Server Error` | Worker encountered an unexpected runtime or DB error | Check Vercel Runtime Logs for `[Cron Reminders] Worker execution error` |

---

## 4. Inspecting Failures & Verifying Execution

1. **In cron-job.org:**
   * Open the job's **Execution History** to confirm HTTP `200` status codes every 5 minutes and inspect response payloads or latency spikes.
   * Enable email/webhook failure notifications in cron-job.org so you are alerted if the endpoint returns `401`, `500`, or `503`.
2. **Manual verification (from a secure terminal, never in a browser):**
   ```bash
   curl -i -H "Authorization: Bearer YOUR_CRON_SECRET" https://www.wafilow.in/api/cron/reminders
   ```
   Verify unauthorized requests fail closed (`401`):
   ```bash
   curl -i https://www.wafilow.in/api/cron/reminders
   ```
3. **In Wafilow / Database:**
   * Confirmed due reminders transition cleanly, stamp `deliveredAt`, and create `Notification` and `ReminderDeliveryAttempt` rows.
   * Failed reminder dispatches populate `lastError` and `nextRetryAt` with exponential backoff (up to `maxAttempts`) and record `"failed"` / `"skipped"` in `ReminderDeliveryAttempt`.
   * Scheduled WhatsApp follow-ups move atomically from `scheduled` -> `queued` -> `sent` (or `failed` if the contact opted out or the 24-hour customer service window closed without an approved template).
4. **In Vercel Logs:**
   * Filter **Logs** for `/api/cron/reminders` or `[Cron Reminders]` to monitor execution errors without exposing `CRON_SECRET`.
