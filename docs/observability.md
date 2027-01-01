# Operating Sir Goose

Start with [the bot and tunnel](../README.md#production-deployment-on-oracle-cloud). The bot works with local logs alone. The optional dashboard uses Grafana Cloud to collect aggregate metrics and check the public URL. No monitoring services run on the VM.

## Local logs

In production, `./logs/app.log` contains JSON lines with UTC timestamps and the image’s short commit. Look for the server name, operation, error category and number of successful changes. A bulk run has a start and a summary. A restart between the two leaves its outcome unknown. The private Discord result has individual failures.

```sh
tail -n 100 -F ./logs/app.log
zgrep -F -- 'CS Club' ./logs/app.log*
docker logs --since 15m --tail 100 sir-goose
docker logs --since 15m --tail 100 cloudflared
```

Keep access to this directory private. New logs omit credentials, profile data, Discord IDs, command arguments and request URLs. **Review old archives before changing retention.** They may contain private data and the next rotation may expire them.

Check the path and `su` user in [the rotation policy](../docker/logrotate.conf). The example uses the VM’s `ubuntu` account with UID and GID 1000. Adjust it to match the owner of the bind mount. Install it on the host and check that logrotate runs daily.

```sh
sudo install -m 0644 docker/logrotate.conf /etc/logrotate.d/sir-goose
sudo logrotate --debug /etc/logrotate.d/sir-goose
systemctl list-timers logrotate.timer
```

The policy keeps about 30 daily rotations. [Logrotate](https://man7.org/linux/man-pages/man8/logrotate.8.html) checks age on rotation, and `copytruncate` can lose a line during the copy. If the file fails, the bot warns once and uses stderr until restart. Repair the mount, recreate the bot and check for a fresh entry. A stalled output can drop lines. Compose limits [Docker logs](https://docs.docker.com/engine/logging/drivers/local/) to three 10 MB files per bot or tunnel container. These logs are short-lived.

## Connect Grafana Cloud

1. Check `https://<host>/health`. Expect exactly `ok` and HTTP 200 while Discord, all shards and MongoDB are ready. Expect an empty 503 during a disconnect. The listener starts after initial login. A stopped process or tunnel can instead give a connection error. Keep Docker’s separate `/` liveness check.
2. Add `METRICS_BEARER_TOKEN` to the bot’s private `.env`. Generate a dedicated secret, for example with `openssl rand -hex 32`. Recreate the bot using the same Compose files. Keep URLs and headers out of proxy logs and bypass caching for both paths. With the token unset, `/metrics` returns 404. Missing or wrong authorization returns 401. Pass credentials only in the HTTPS authorization header.
3. Create a [Metrics Endpoint job](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-infrastructure/integrations/integration-reference/integration-metrics-endpoint/) named `goose-prod` for `https://<host>/metrics` at 60 seconds. Select **Bearer** and paste only the token value. Confirm `sir_goose_servers{job="goose-prod"}` in Explore.
4. Add a [Synthetic Monitoring HTTP check](https://grafana.com/docs/grafana-cloud/observe-and-act/testing/synthetic-monitoring/create-checks/checks/http/) named `goose-prod-health`. Use one nearby location every minute, `GET /health` on the public HTTPS host, redirects off, status 200 and body matching `^ok$`. Never probe a personal verification link. Avoid duplicate notifications if the check has built-in alerts.
5. [Import](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/import-dashboards/) [sir-goose-dashboard.json](sir-goose-dashboard.json) and choose the stack’s Prometheus data source. The environment selector uses the scrape job. The public check uses that name plus `-health`. Give a test bot its own token and jobs, for example `goose-test` and `goose-test-health`.

### Reading the dashboard

- **Community** uses the Discord cache. Memberships include bots and count someone in three servers three times. A server with an unknown size stays in the total but has no size group. **Linked accounts** counts distinct Discord IDs with a saved verified profile, including people who have left. Overrides alone do not count.
- **Database cost** is one read-only aggregation when export starts and once every 24 hours, with a two-second server limit and disk spill disabled. A failure leaves the previous count and timestamp in place. There is no count before the first success. Scrapes and health checks issue zero MongoDB or Discord requests.
- **Sign-in** shows attempts by issuing app. A return means the bot claimed the callback, including cancellations. A save means the profile was written. Retries, abandoned tabs and time boundaries make the three counts differ. A student stuck on a Microsoft page may never return. **Possible interruption** flags 10 or more redirects and no returns for the same app over 30 minutes, sustained for five minutes with continuous scrapes. It only appears on the dashboard. Verify with `/reverify` and check the app registration before switching. A successful backup sign-in says nothing about primary recovery.
- **Verification roles** separates saved profiles from subsequent server checks. Partial means at least one Discord change succeeded before another failed. Check `/verifycheck` in the affected server. A bulk preview counts as a job and makes no role writes. A retry counts as its own job.
- **No data** means missing samples or too little history. The interruption check needs 36 minutes of one-minute samples. **No recent attempts** means the bot saw no redirects in the window. Counter totals are estimates between scrapes. A restart can lose events before the next scrape.

One minute between checks means 44,640 HTTP checks per 31 days. The bot’s export is tested against a 120-series and 16 KiB budget, about 0.68 GiB of response bodies per month at that limit. Include other jobs, probe metrics and traffic when reviewing [hosted usage](https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/synthetic-monitoring/).

## Email alerts

Create an [email contact point](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/) and send a test. For each query below use a [Grafana-managed rule](https://grafana.com/docs/grafana/latest/alerting/alerting-rules/create-grafana-managed-rule/) with an instant query every minute and threshold **above 0**. Use the stated pending period. Scope notifications by environment, alert and issuing app. Link the dashboard and include the first action. Keep test notifications separate.

Use [Keep last state](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/nodata-and-error-states/) for missing samples on individual service checks. The telemetry rule handles missing data. Route evaluation errors separately. For the two 15-minute sign-in rules, use a contact point with **Disable resolved message**. A quiet window cannot prove recovery.

**Public check fails for 5 minutes.** Check cloudflared, the VM, container startup and dependency panels.

```promql
1 - min(probe_success{job="goose-prod-health"})
```

**Monitoring stopped for 10 minutes, no extra pending period.** Check probe settings, then scrape credentials. A failed public check already covers a bot outage.

```promql
(
  absent_over_time(sir_goose_process_start_time_seconds{job="goose-prod"}[10m])
  and on() (min(probe_success{job="goose-prod-health"}) == 1)
) or on() absent_over_time(probe_success{job="goose-prod-health"}[10m])
  or on() vector(0)
```

**Sign-in settings invalid or unavailable for 5 minutes.** Inspect `/adminconfig view` and the active app’s environment settings.

```promql
max(sir_goose_sign_in_config{job="goose-prod",mode=~"invalid|unknown"})
  or 0 * max(sir_goose_sign_in_config{job="goose-prod"})
```

**Microsoft rejected client credentials, no pending period.** Check the affected app’s secret and renewal date. Only a token exchange can set this timestamp.

```promql
(time() - max by (issuer) (
  max_over_time(sir_goose_last_invalid_client_timestamp_seconds{job="goose-prod"}[15m])
)) < bool 900
```

**Three service failures without a save for the same app in 15 minutes, no pending period.** Check the token, Graph and save stages. Cancellations and rejected individual grants are excluded.

```promql
(
  sum by (issuer) (increase(sir_goose_sign_in_results_total{
    job="goose-prod",result=~"token_failed|graph_failed|save_failed"
  }[15m])) >= bool 3
) * (
  sum by (issuer) (increase(sir_goose_sign_in_results_total{
    job="goose-prod",result="linked"
  }[15m])) == bool 0
)
```

**File logging unavailable for 5 minutes.** Check Docker logs and mount permissions.

```promql
1 - min(sir_goose_log_file_available{job="goose-prod"})
```

**Less than 1 GiB free for 15 minutes.** Check the log filesystem and rotation schedule.

```promql
min(sir_goose_log_filesystem_available_bytes{job="goose-prod"}) < bool 1073741824
```

## Rollout and rollback

On a test bot, verify a sign-in and role sync, then break only the scrape job’s token. Health and verification should keep working. Restore the token and check that metrics return. Rehearse an outage, recovery and a low-space alert using a temporary test threshold. Disable test jobs afterwards.

To turn off hosted monitoring, pause alerts and jobs, unset `METRICS_BEARER_TOKEN` and recreate the bot. Local logs and `/health` continue. The former monitoring Compose profile and separate port 8080 have been retired. If upgrading an existing installation, review old monitoring containers and archives separately. Keep the tunnel, data and logs when rolling back an image or rotation policy.
