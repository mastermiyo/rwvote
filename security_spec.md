# Vote by Rebirth Security Specification

## Data Invariants
1. **Primary Administrator Identity**: Only a verified Google sign-in (`email_verified == true`, `sign_in_provider == 'google.com'`) matching `rebirth.worshippers@gmail.com` may add or remove authorized directors or delete polls.
2. **Authorized Director Access**: Archive listing, poll creation, configuration reads, and closed-poll tally reads are restricted to the primary administrator or emails registered in `directors/{sha256(email)}`.
3. **Zero Interim Results**: `tallies/{pollId}` cannot be read by anyone—including authorized directors or the poll creator—while the poll is open (`closed == false && request.time.toMillis() < end`).
4. **Closed Poll Confidentiality**: Once closed, `polls/{pollId}` cannot be read by unauthenticated callers; only `pollStatus/{pollId}` confirms closed state.
5. **Atomic Poll Creation**: A `polls/{pollId}` document can only be created when matching `pollStatus`, `pollConfigs`, `tallies`, and `pinAttempts` documents are created in the same atomic batch.
6. **Terminal Early Closure**: Early closure can only transition `closed` from `false` to `true` by the poll creator or primary administrator; closed polls cannot be reopened.
7. **Aggregate-Only Tallies**: `tallies/{pollId}` increments `total` by exactly `+1` per ballot up to 4,000, while keeping `ownerId` and `pollId` immutable and storing zero individual choices, names, emails, or raw IPs.
8. **Race-Free Duplicate Safeguards**: `guards/{pollId}/entries/{digestId}` are write-once (`create` only while open, zero reads/updates) using 64-char hex HMAC-SHA256 digests so simultaneous duplicate votes fail atomically.
9. **Brute-Force Lockout**: `pinAttempts/{pollId}` tracks rolling 15-minute failed attempts (capped at list size 20) and locks PIN checks after 5 failed guesses.
10. **Strict Key & Size Bounds**: Every document enforces exact `hasAll` / `hasOnly` keys, valid ID regexes, bounded strings, and bounded arrays.

## The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unverified Primary Admin Spoof**: Sign in with `email: "rebirth.worshippers@gmail.com"`, `email_verified: false` -> create `/directors/{id}`.
2. **Unauthorized Director Escalation**: Signed-in non-admin Google user creates `/directors/{theirHash}` for themselves.
3. **Shadow Ghost Field on Poll**: Authorized director creates `/polls/{id}` with extra field `isAdmin: true`.
4. **Owner Spoofing on Poll**: Authorized director creates `/polls/{id}` with `ownerId: "someone-elses-uid"`.
5. **Interim Tally Snooping**: Poll creator calls `get` on `/tallies/{id}` while `end > request.time` and `closed == false`.
6. **Anonymous Poll Enumeration**: Unauthenticated user calls `list` on `/polls`.
7. **Oversized Document ID Poisoning**: Caller writes to `/polls/<1500-char-id>`.
8. **Reopen Closed Poll**: Poll creator updates `/pollStatus/{id}` from `closed: true` back to `closed: false`.
9. **Tally Jump Attack**: Anonymous caller updates `/tallies/{id}` with `total: existing.total + 10` or `total: 4001`.
10. **Post-Close Vote Stuffing**: Anonymous caller creates `/guards/{id}/entries/{digest}` or updates `/tallies/{id}` after `end <= request.time`.
11. **Guard Read / Enumeration**: Any user calls `get` or `list` on `/guards/{id}/entries`.
12. **Unbounded Attempts Array Poisoning**: Director updates `/pinAttempts/{id}` with 25 timestamps or a non-integer entry.
