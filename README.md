# Quorum | Rebirth Vote

Standalone link polls for vote.rebirthworship.org. This repository contains no real ballots, member directory, credentials or mailing integrations.

## Try the site
Use Node 22 or newer. Run npm ci and npm start, then visit http://127.0.0.1:4173. Practice data lives in memory until restart. Use the practice creator button, add questions and open the poll. Save the four-digit results code separately. Open the copied URL in a second tab, vote, then close early from My polls or wait out the timer. Run npm test to check the ballot logic. Never expose the local server publicly.

## Live setup
See HANDOFF.md before connecting a dedicated Firebase project and Cloudflare Worker. Use only the production Worker for real voting.

## Privacy boundaries
Anyone holding the link can vote or forward it. For each question select a target option and a whole percentage (default 70). The quota is met when target votes divided by all submitted ballots reaches that percentage, without rounding. No ballots means quota unreached. All questions close together using server time. The public link shows only Poll closed. Only the Rebirth account and allowlisted directors may see the archive and standard quota results. For Director or board and Shared account holder, even the quota status requires the code. Anyone on the allowlist also needs this code for totals. Protected early closure requires both the creator account and code. The creator sees it once. There is no email or PIN recovery.

Only aggregate counters are kept, without individual ballots. The same server processes the request and network address, so an infrastructure operator monitoring requests or tally changes could infer votes. Very small groups can reveal individual choices. A four-digit code is a modest barrier, with five failed guesses per poll per rolling 15 minutes. A malicious guest can temporarily lock access. Use for informal polls, not elections requiring independently verifiable secrecy.

Strict mode checks browser cookie and exact public IP separately. It can block others on shared Wi-Fi. Shared Wi-Fi mode checks only the browser cookie. Changing network and browser can defeat these controls. Repeat mode explicitly permits additional submissions. Poll-specific keyed digests remain in the restricted poll document until deletion. Keep provider logs private and do not log bodies or IP addresses. Delete expired records manually under your retention policy. Designed for small groups, with a limit of 4,000 submissions per poll and optimistic concurrency retries.

