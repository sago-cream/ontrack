# TRA transfer detail data plan

The transfer timeline uses the existing daily timetable. Only the red showcase uses sample trains. Platform numbers are omitted in both views.

## Platform availability

The [TDX rail OpenAPI definition](https://tdx.transportdata.tw/webapi/File/Swagger/basic/5fa88b0c-120b-43f1-b188-c379ddb2593d) lists Platform on TRA StationLiveBoard. The value 00 means unassigned. Neither the daily nor the common stop-time schema includes a scheduled platform. StationTransfer.BusTransfer.Platform refers to a bus bay. An anonymous Taipei station query required an API key, so actual coverage remains unverified. Verify how often assignments are present and correct before enabling any polling.

## Reuse the existing Worker cache

- The Worker sends the terminus ID and ordered station IDs once per connection train, before pruning candidate interchanges. The app slices the stops at the selected interchange and reverses the destination-side slice into travel order. Missing stop lists from older Workers omit the disclosure.
- Keep the existing seven-day station-pair fare cache. Watch distinct ODFare misses from transfer legs separately. These are outside the platform estimate below.
- Use TrainLiveBoard for delays. Preserve unknown delay as unknown instead of treating missing data as zero. Only show on-time status with fresh observations. The existing background delay snapshot can be 10–60 minutes old.
- If needed, refresh LineTransfer and StationExit weekly in shared storage. Match line pairs explicitly. An exit coordinate does not establish an indoor walking route.

## Optional platform pilot

Use Basic v3 Rail/TRA/StationLiveBoard/Station/{StationID} only for today's selected boarding or transfer station within 20 minutes of departure. Prioritize the transfer station. Project StationID, TrainNo, Platform, ScheduleDepartureTime, RunningStatus, UpdateTime. Validate actual responses before rollout. Do not assume the endpoint supplies both sides of a change.

Cache by station and Taipei service date in D1, shared across trips and clients. Coalesce concurrent misses with an atomic expiring lease. Reuse for at least 120 seconds or the published update interval, whichever is longer. Only refresh on demand. Match by train and scheduled departure, checking the date at midnight. Hide missing, 00, mismatched or older-than-five-minute assignments. Never infer a platform from direction. Back off on errors and respect Retry-After.

Reserve at most 30 station fetches per Taipei day globally, including retries, with a separate monthly stop at 0.7 points for this pilot. Count calls and billed bytes, reconcile with the usage dashboard, and share a key-wide rate limiter with scheduled jobs and fare calls. Skip optional calls when the key is busy or the overall budget is low. No per-user polling.

## Estimate

Dec 1–26 dashboard totals were 1,191 requests, 59,512 KB and 1.186 displayed points. The 31-day baseline is about 1.41 points. Basic service adds calls / 1,500 and MB / 150. At 30 calls/day for 31 days and an assumed 10 KB per response, the pilot adds about 0.68 points, for roughly 2.10 total. This is a scenario, not a guaranteed ceiling. The free tier allows 3 points/month and 5 calls/minute per key. Existing daily refresh limits are upper bounds on calls, not a monthly credit guarantee.

[TDX pricing and usage guidance](https://tdx.transportdata.tw/pricing) · [Rail API](https://tdx.transportdata.tw/api-service/swagger/basic/5fa88b0c-120b-43f1-b188-c379ddb2593d) · [V3 schema](https://pkg.go.dev/github.com/minchao/go-tdx@v0.22.0/basic/rail/v3)
