# ChristMapTap

A single-room geography quiz for a remote call. Share the host tab in Zoom or Discord and send players the join link from the lobby.

## Run locally

Use Node.js 20.19 or newer and run `npm start`. Open [the host screen](http://localhost:3000/host) and sign in with the password printed in the terminal. Open the join link in another browser or a private window to try the quiz.

Each `npm start` creates a fresh lobby in memory using the current `questions.json`, even if `QUIZ_DB` is set. Restarting clears players and scores and generates a new join link.

During play, select **Start quiz**, watch confirmations come in, then select **Lock answers** and **Reveal results**. The reveal map numbers guess pins to match the score list. Select a player’s name to zoom to their guess. **Show final results** displays the converted points.

## Host remotely

Deploy one Node process behind HTTPS. Set `HOST_PASSWORD` to a long, unique password and `SECURE_COOKIES=1`. Start it with `node server.mjs`. The process listens on `PORT` (3000 by default). Open `/host` on the public HTTPS origin so the generated player link uses that origin.

For a deployment under `/christ-map-tap/`, set `BASE_PATH=/christ-map-tap` and open `/christ-map-tap/host`. Route all requests under that prefix to the app port. The proxy can preserve or strip the prefix before forwarding. If the proxy strips it, redirect the bare `/christ-map-tap` URL to `/christ-map-tap/` at the proxy.

By default the quiz runs in memory, including on Node.js 20.19. Browser refreshes preserve player sessions while the server is running. A process restart starts a fresh quiz. For optional SQLite persistence on Node.js 22.13 or newer, set `QUIZ_DB` to a file on a persistent writable disk.

The player and host browsers need internet access for the MapLibre assets and OpenFreeMap tiles. The app uses the OpenFreeMap Positron style with symbol layers removed before rendering. Keep map attribution visible in the shared tab.

## Questions and scoring

Edit `questions.json` before starting. It accepts one to ten entries. Each question needs a prompt and an answer expressed as latitude and longitude. Use `answerLabel` for the place name and country shown at reveal. The full-credit and zero-credit distances default to 10 and 1,000 miles respectively. Scores between those distances interpolate linearly and round to the nearest integer. Missing guesses score zero.

Final points use the same raw total cutoffs for every question set. The included ten-question game has a maximum raw total of 1,000 and a maximum of 10 final points.

For a persisted deployment, use a different `QUIZ_DB` file to start a fresh quiz. Keep the question file fixed once the quiz starts so reconnecting players retain consistent scoring.

Run `npm test` for the scoring and session checks.
