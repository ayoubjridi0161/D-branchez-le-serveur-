# Demo script

About 10 minutes. Rehearse with 4 browser profiles: **A**, **B**, **C**, **D**. Use real profiles (or different browsers), not tabs of one profile, because each profile is one device with its own storage.

## Before the demo

1. **Server key.** In `server/.env`, set a fixed `JWT_PRIVATE_KEY` (`npm run keygen`). Without it, a server restart invalidates every earlier login token.
2. **Start the server.** In `server`, run `npm run dev` (port 8787). If it's hosted on a free tier, open `/health` first to wake it up.
3. **Start the app.** In `museum-p2p`, run `npm run dev` (port 5173).
4. **Create accounts.** Open the app in A, B, C and D and create one account per profile, for example `alice`, `bob`, `carol`, `dave`.
5. **Have files ready on A:** one image and one PDF of a few MB.
6. **Check the peer list.** Every profile should list the 3 others by username. If one is missing, reload it: the public MQTT brokers sometimes need a few seconds.

## 1. The game: fix an article together

1. On A, under **New game article**, enter a title such as `History mistakes`, the text `The Moon landing was in 1970. The Eiffel Tower is in Rome.`, and two missions:
   - "Fix the date", rules `+ 1969` and `- 1970`;
   - "Fix the city", rules `+ in Paris` and `- Rome`.
2. The article appears on B, C and D within a second. B and C open it.
3. B changes `1970` to `1969`. Every screen shows the new text, and the first mission shows "completed by bob". Only B gets the "Mission completed" message.
4. C changes `Rome` to `Paris` at the same time as someone else types. Both changes are kept.
5. The **Progress** board shows bob 1, carol 1 on every screen, including after a reload.
6. **Point to make:** the text is shared and merged like a Google Doc, but with no server. A mission is checked automatically by the player's own browser, and the signed "completed" record is sent to every peer.

## 2. Live shared data (votes)

1. In the **Media library**, A uploads the image with a title, and it appears on B, C and D within a second.
2. B and C open it and upvote. The vote count updates on all four screens.
3. **Point to make:** no server stores the articles or the votes. Every browser holds a copy and they sync directly with each other.

## 3. A modified client cannot change someone else's vote

1. On D, open the article that B and C voted on, then open the browser console (F12) and paste this. It overwrites another user's vote while keeping their old signature, which is what a modified client would do:

   ```js
   const name = [...museum.doc.share.keys()].find((k) => k.startsWith('votes:'))
   const votes = museum.doc.getMap(name)
   const [victim, entry] = [...votes.entries()].find(([id]) => id !== museum.selfId)
   votes.set(victim, { ...entry, value: -entry.value, counter: entry.counter + 100 })
   ```

2. The vote count does not change on any screen, and each console shows `Rejected an invalid value`. Run `votes.get(victim).value` on D: the genuine vote is back, because the other peers restored it.
3. **Point to make:** every vote is signed with a key that never leaves its owner's browser. Every peer checks the signature itself, even when the owner is offline.

## 4. Files travel as verified pieces

1. A uploads the PDF.
2. B opens it and shows "Collecting parts from peers: n / m", then the PDF.
3. **Point to make:** the file is cut into 256 KB pieces, each named by its SHA-256 hash. B checks every piece it receives and rejects a damaged or tampered one, then fetches it from someone else.

## 5. A file survives its uploader going offline

1. Wait about 10 seconds after the upload. On C, open the PDF, then **Storage details > Check copies**. Each piece shows 3 or more copies online.
2. Close A completely.
3. D opens the PDF. It loads from B and C.
4. **Point to make:** every device runs the same calculation and agrees, with no coordinator, on which 3 devices keep each piece. They fetch it in the background.

## 6. Offline and storage (optional, if time allows)

1. On B, switch the network off (DevTools > Network > Offline) and reload. The game articles, progress, votes and PDF are still there.
2. **Storage details** shows how much this device stores out of 200 MB of files. When full, the least recently used pieces are removed first, never the ones the device is responsible for.

## If something goes wrong

- **A profile shows "Connecting..." for a long time:** reload it. Peer discovery goes through public MQTT brokers.
- **A username shows as a random name:** the profile hasn't received that user's login token yet. Wait a few seconds.
- **"No holder online for part of this article":** every device that holds the article is offline. That's expected; it's the first known limit in the report.
