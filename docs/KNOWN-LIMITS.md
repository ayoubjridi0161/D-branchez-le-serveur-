# Known limits

The museum works without a central data server: articles, votes and scores live in the visitors' browsers and travel directly between them. This section states what the design guarantees and what it doesn't.

## Availability is not guaranteed

Each article is cut into pieces, and each piece is kept by 3 devices chosen from those seen in the last 7 days. If all 3 are offline at once, and nobody else who opened the article is online, that article can't be opened until one of them comes back. The app shows "No holder online for part of this article" instead of failing silently.

Each device also stores at most 200 MB of articles. When a device is full of pieces it must keep, it stops taking new ones, and those pieces have fewer than 3 copies until space frees up.

## Who wrote something is guaranteed; whether it's honest is not

Every vote, score and article entry is signed with a key that never leaves its owner's browser. The login server certifies that key, and every peer checks both signatures. Nobody can change, delete or replay someone else's entry: the other peers reject it and restore the genuine one.

A modified client can still lie about **its own** data. It can sign a high score it never earned, because no one checks how a score was obtained. Fixing that would require the server, or a game played under server control, to confirm scores.

## The server is still needed for logins and new scores

The server creates accounts, signs login tokens, and decides the order of leaderboard versions. It never sees articles or votes. If it's down:
- everything already loaded keeps working, including leaderboards (peers share them);
- signatures are still checked, using the server's public key saved in each browser;
- people who are logged in can keep voting until their token expires (12 hours);
- nobody can log in, create an account, or save a new score.

The server keeps a copy of each player's best score, so a peer that missed updates from other peers still gets the latest leaderboard from the server. Commits for a leaderboard are ordered by a lock inside one server process, so the server must run as a single instance.

A browser that has never seen the server's public key can't check signatures until it reaches the server once.

## Clocks

Signed entries carry the author's device time, which is only used to check that the entry was made while its login was valid (5 minutes of tolerance). The order of a user's own votes is decided by a counter that only goes up, not by clocks. A user whose clock is badly wrong may have their entries rejected.

## Fake accounts and fake devices (Sybil)

- One person can create many accounts. The only limit is the server's rate limit of 20 login or sign-up attempts per 15 minutes per IP address. Each account gets one vote per article, so many accounts mean many votes.
- The list of devices used to decide who stores what is not signed. A cheater could add fake devices so that fewer real devices are asked to keep copies. This weakens redundancy, but it can never delete the last copy: a device only removes a piece after all 3 of its assigned devices are online and confirm they hold it.

## Anyone logged in can upload

There is no moderation and no admin role yet. Articles can't be modified or deleted once uploaded, including by their author. Uploaded HTML is shown in a sandboxed frame so it can't run scripts inside the app.

## Privacy

The museum is public by design. Peers find each other through public MQTT brokers, and anyone who knows the app and room names can join and read all shared data: articles, votes, usernames and user IDs. Data is not encrypted at rest in the browser. Passwords never leave the login server, and are stored there as salted `scrypt` hashes.

## Other limits

- **Rate limit:** each peer can download at most 100 pieces (about 25 MB) per 10 seconds from another peer. The limit is per connection, so a peer that reconnects gets a fresh allowance.
- **Server key:** keys are never revoked. A browser trusts every server public key it has seen, so a leaked server key would have to be fixed by publishing a new version of the app.
- **Growth of the shared data:** each vote change adds a little to the shared history, which is never cleaned up, so the shared data slowly grows with activity. Devices not seen for 7 days are ignored for storage, but stay listed.
- **Scale:** every peer checks every signature and holds the whole catalog, votes and scores. This suits a museum with hundreds of articles and visitors, not millions.
