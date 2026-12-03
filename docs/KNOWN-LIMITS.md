# Known limits

The museum works without a central data server: game articles, mission progress, files and votes live in the visitors' browsers and travel directly between them. Visitors can create or join rooms; each room has its own saved Yjs document and P2P network. Every visitor also stays connected to the built-in **Grand Hall**, whose document holds general room information and the Grand Hall leaderboard. This section states what the design guarantees and what it doesn't.

## Availability is not guaranteed

Each file of the Media library is cut into pieces, and each piece is kept by 3 devices chosen from those seen in the last 7 days. If all 3 are offline at once, and nobody else who opened the article is online, that file can't be opened until one of them comes back. The app shows "No holder online for part of this article" instead of failing silently.

Each device also stores at most 200 MB of files. When a device is full of pieces it must keep, it stops taking new ones, and those pieces have fewer than 3 copies until space frees up.

## Who wrote something is guaranteed; whether it's honest is not

Every game article, mission completion, vote and uploaded file is signed with a key that never leaves its owner's browser. The login server certifies that key, and every peer checks both signatures. Nobody can change, delete or replay someone else's signed entry, or change a mission's rules: the other peers reject it and restore the genuine one.

A modified client can still lie about **its own** data. It can sign a completion for a mission it never solved, because nobody replays the edit that solved it. Fixing that would need the server to check missions.

## The game text itself is not signed

The text of a game article is edited by everyone together (each edit is merged, nobody's change overwrites another's). Those edits are not signed, so:
- a modified client, or any logged-in player, can vandalise an article, for example by deleting it all. Peers keep the full edit history, but there is no "undo someone else's edits" button yet;
- the mission rules ("must contain…", "must not contain…") are stored in the shared data, so a curious player can read the answer in the console;
- if two players edit at the same moment and only their combined edits solve a mission, nobody is credited. The next player whose own edit makes the mission pass gets it.

## The server is only needed for logins

The server creates accounts and signs login tokens. It never sees articles, game progress or votes. If it's down:
- everything already loaded keeps working, and progress still syncs between peers;
- signatures are still checked, using the server's public key saved in each browser;
- people who are logged in can keep playing and voting until their token expires (12 hours);
- nobody can log in or create an account.

A browser that has never seen the server's public key can't check signatures until it reaches the server once.

## Clocks

Signed entries carry the author's device time, which is only used to check that the entry was made while its login was valid (5 minutes of tolerance). The order of a user's own votes is decided by a counter that only goes up, not by clocks. A user whose clock is badly wrong may have their entries rejected.

## Fake accounts and fake devices (Sybil)

- One person can create many accounts. The only limit is the server's rate limit of 20 login or sign-up attempts per 15 minutes per IP address. Each account gets one vote per article, so many accounts mean many votes.
- The list of devices used to decide who stores what is not signed. A cheater could add fake devices so that fewer real devices are asked to keep copies. This weakens redundancy, but it can never delete the last copy: a device only removes a piece after all 3 of its assigned devices are online and confirm they hold it.

## Anyone logged in can create game articles and upload files

There is no moderation and no admin role yet. Game articles (title and missions) and uploaded files can't be modified or deleted once uploaded, including by their author. Uploaded HTML is shown in a sandboxed frame so it can't run scripts inside the app.

## Privacy

Room names are stored in the shared Grand Hall Yjs document, so the directory is persistent and available to visitors who connect to Grand Hall. The Grand Hall leaderboard is also shared there; progress in a custom room stays in that room and has a separate leaderboard. Each room uses a separate Yjs document, local persistence key and P2P network, so peers in other rooms do not receive that room's game articles, progress, files, votes, usernames or user IDs.

Rooms are public, not access-controlled: anyone who can see or learn a room's ID can join and read its shared data. Peers find each other through public MQTT brokers, and shared data is not encrypted at rest in the browser. Passwords never leave the login server, and are stored there as salted `scrypt` hashes.

## Other limits

- **Rate limit:** each peer can download at most 100 pieces (about 25 MB) per 10 seconds from another peer. The limit is per connection, so a peer that reconnects gets a fresh allowance.
- **Server key:** keys are never revoked. A browser trusts every server public key it has seen, so a leaked server key would have to be fixed by publishing a new version of the app.
- **Growth of the shared data:** each vote change and each text edit adds a little to the shared history, which is never cleaned up, so the shared data slowly grows with activity. Devices not seen for 7 days are ignored for storage, but stay listed.
- **Scale:** every peer checks every signature and holds every game article, all progress, the file catalog and votes. This suits a museum with hundreds of articles and visitors, not millions.
