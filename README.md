# ChristMapTap

A single-room geography quiz for a remote call. Share the host tab in Zoom or Discord and send players the join link from the lobby.

## Run locally

Install Node.js 22.13 or newer, then run `npm start`. Open [the host screen](http://localhost:3000/host) and sign in with the password printed in the terminal. Open the join link in another browser or a private window to try the quiz.

Each `npm start` creates a fresh lobby in memory using the current `questions.json`, even if `QUIZ_DB` is set. Restarting clears players and scores and generates a new join link.

During play, select **Start quiz**, watch confirmations come in, then select **Lock answers** and **Reveal results**. The reveal map numbers guess pins to match the score list. Select a player’s name to zoom to their guess. **Show final results** displays the converted points.

## Host remotely

Deploy one Node process behind HTTPS on a host with a persistent writable disk. Set `HOST_PASSWORD` to a long, unique password, `SECURE_COOKIES=1`, and `QUIZ_DB` to a SQLite file on that disk. Start it with `node server.mjs` to use the configured database. The process listens on `PORT` (3000 by default). Open `/host` on the public HTTPS origin so the generated player link uses that origin.

The player and host browsers need internet access for the MapLibre assets and OpenFreeMap tiles. The app uses the OpenFreeMap Positron style with symbol layers removed before rendering. Keep map attribution visible in the shared tab.

## Questions and scoring

Edit `questions.json` before starting. It accepts one to ten entries. Each question needs a prompt and an answer expressed as latitude and longitude. Use `answerLabel` for the place name and country shown at reveal. The full-credit and zero-credit distances default to 10 and 1,000 miles respectively. Scores between those distances interpolate linearly and round to the nearest integer. Missing guesses score zero.

Final points use the same raw total cutoffs for every question set. The included ten-question game has a maximum raw total of 1,000 and a maximum of 10 final points.

For a persisted deployment, use a different `QUIZ_DB` file to start a fresh quiz. Keep the question file fixed once the quiz starts so reconnecting players retain consistent scoring.

Run `npm test` for the scoring and session checks.
