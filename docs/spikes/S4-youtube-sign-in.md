# Spike S4: YouTube Sign-In From Electron

**Result: pass.** Google sign-in works from Electron with its default user agent, and separate
partitions keep separate sign-ins across a restart. Three signed-in YouTube accounts at once has
not been shown.

## Results

| Partition | After sign-in                                     | After restart                                |
| --------- | ------------------------------------------------- | -------------------------------------------- |
| 1         | YouTube signed in                                 | **Still signed in**                          |
| 2         | Stopped at Google's verification of a new account | Google session kept; account setup step next |
| 3         | Stopped in account creation                       | Signed out                                   |

- **No embedded-browser block:** Google accepted sign-in with the default user agent, which
  includes `Electron/<version>`. Cookie import and device-code sign-in are not needed.
- **Persistence and isolation:** each partition kept its own state across a full restart.
- **Account creation is not sign-in:** Google flags accounts newly created on an unfamiliar device
  for verification. Create accounts on a phone, then sign in at the hub.
- No session data or screenshots were kept.

## Decision

Sign in inside the web widget with the default user agent and one persistent partition per account
(`persist:<instanceId>`). Untested: persistence over days, and Google's periodic re-verification.
