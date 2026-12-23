# Project status: stopped (23 December 2026)

Development has stopped. The owner works full time and cannot run the demand testing and upkeep this app needs. The code is kept for reference and possible reuse. Nothing is deployed and nothing was published to an app store.

## Where it stands

**Built and merged** (pull requests 1 to 4): native Android and iOS app code, Postgres schema with Row Level Security, research worker, in-app review screens, optional accounts, visitor place suggestions and an Android APK build in CI.

**Never done:**

- No hosted backend. No Supabase project was created, so nothing has run against a real server. The APK runs in preview mode with sample places.
- No verified catalogue. The 36 researched places in `supabase/research/` are unreviewed leads.
- No iOS binary, signed store build, physical-phone testing or crash reporting.
- Sign-in email template and SMTP are not set up.
- The privacy text has not been reviewed.

**Known issues:**

- Map cluster counts are hard to read.
- The Android emulator smoke test is flaky: on the last feature branch it failed twice at different early steps and passed on the third run.
- GPS capture for place suggestions has not been tried on a real phone.

**Last recorded tests** (pull request 4): 82 database tests and 95 unit tests passed.

## Market check (23 December 2026)

A desk check, not user research.

- [glide](https://play.google.com/store/apps/details?id=com.glidetrips.glide) saves places from Instagram and Google Maps to a personal map (50K+ downloads). Its store listing mentions no crowd levels.
- Google Maps already shows busyness where it has enough visit data ([help page](https://support.google.com/maps/answer/11323117)).
- [CrowdWise](https://crowdwise.in/) advertises crowd predictions for Indian destinations, including Goa.
- Goa reported about 1.08 crore tourist arrivals in 2025 ([Goa Tourism](https://goatourism.gov.in/?p=17580)). This does not show demand for the app.
- Main risk: a live crowd level needs 3 reports within 2 hours, which quiet places with few users will rarely get.
- No clear revenue model.

## If someone picks it up again

Test demand before writing code: one page of quiet places, a signup, and a few businesses asked whether they would pay for a labelled listing. Suggested bar: 200 signups and 2 paying businesses.

If that passes:

1. Create an empty Supabase project used only by this app. The security migration changes access rules for every public table, so never run it in a shared project.
2. Follow [`runbook.md`](runbook.md) to apply migrations and create the first reviewer.
3. Follow [`../apk.md`](../apk.md) to build the app.
4. Verify and publish real places, then test on physical phones.
5. Recheck dependencies and the terms of every data source, which will have moved on.
