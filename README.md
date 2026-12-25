# CoDraw

A real-time collaborative whiteboard for sketching algorithms, planning systems, and working through ideas together. Share a link to draw on the same canvas, see each other’s cursors, and come back to the saved board later.

[Quick start](#quick-start) · [Using CoDraw](#using-codraw) · [Tech stack](#tech-stack) · [Architecture](#architecture) · [Configuration](#configuration) · [Testing](#testing)

![CoDraw showing a binary search tree with the path from 8 to 4 to 6 highlighted and a collaborator pointing at the result](docs/codraw.png)

*An example interview session. One person draws the tree while the other traces the search for 6.*

## Quick start

You need **Node.js 24** (recommended), npm, and Git. One Node.js process serves the web app and handles live collaboration. SQLite stores boards locally, so you can skip database setup and the `.env` file for your first run.

```bash
git clone https://github.com/krishnavermac/CoDraw.git
cd CoDraw
npm ci
npm start
```

Open **[http://127.0.0.1:3000](http://127.0.0.1:3000)**. If you already cloned the repository, run just `npm ci` and `npm start` in the folder containing `package.json`.

### Try it in two tabs

1. Wait for **Live**. The address bar now contains a unique `?room=...` link.
2. Select **Share board** and paste the copied link into a second tab.
3. Draw a circle in the first tab. In the second, select **T**, click inside the circle, type a number, and press **Enter**.
4. Choose **Undo** in either tab. The number disappears for both participants. Choose **Redo** to restore it.
5. Bookmark the room link. Restart the server and open that same link to check that the drawing survived.

Opening the root address again creates a fresh board. A link beginning with `127.0.0.1` or `localhost` works only on your computer. To invite someone on another device, use a [hosted instance](#deployment).

## Using CoDraw

| Goal | Controls |
| --- | --- |
| Sketch or erase | Choose **Pen** or **Eraser**, then drag. Each continuous stroke counts as one action. |
| Draw a diagram | Select **Rectangle**, **Circle**, or **Line**, then drag between two points. |
| Label a drawing | Select **T** and click the canvas. Press **Enter** to save or **Esc** to cancel. |
| Change appearance | Pick a color and choose **S**, **M**, **L**, or **XL** before drawing or adding text. |
| Move around | Drag with the **Hand** tool. Use the mouse wheel or **− / +** to zoom from 25% to 400%. Each participant controls their own view. |
| Save an image | Pan and zoom to frame the drawing, then select **PNG**. The download shows the visible area on white, without the grid or cursors. |
| Save a PDF | Select **Print**, then choose **Save as PDF** in the browser’s print dialog. |

> **History is shared.** Undo affects the most recent action in the room, even if someone else made it. A new edit discards the redo history. Confirming **Clear** removes the drawing and its history for everyone. Export a copy first if you need one.

## Tech stack

| Layer | Technology | Role |
| --- | --- | --- |
| Browser | HTML, CSS, JavaScript, Canvas 2D API | Render strokes, shapes, text, and live previews |
| Server | Node.js, Express | Serve the interface and handle optional sign-in |
| Collaboration | Socket.IO | Route edits, previews, and cursor positions to the correct room |
| Storage | SQLite via `node:sqlite` or MongoDB | Persist each board’s revision, actions, and redo history |
| Multiple servers | Redis, Socket.IO Redis adapter | Forward room events between Node.js processes |
| Optional access control | JSON Web Tokens, express-rate-limit | Authenticate sockets and limit failed login attempts |
| Tests | Node.js test runner, Socket.IO client | Exercise real connections, persistence, and recovery |

## Architecture

```mermaid
flowchart TD
    A["Browser A"] <-->|Socket.IO| S["Node.js server"]
    B["Browser B"] <-->|Socket.IO| S
    S --> V["Validate and queue edits by room"]
    V --> D{"Storage mode"}
    D -->|Default| L["SQLite file"]
    D -->|Configured| M["MongoDB"]
    S <-->|Optional| R["Redis adapter"]
    R <--> N["Other Node.js servers"]
    N --> M
```

### How a stroke reaches everyone

1. **Join.** The server sends a snapshot of the room, including its current revision. A late joiner can immediately see earlier work.
2. **Preview.** While the pen moves, other participants see temporary segments. Cursor updates are throttled to roughly 30 per second.
3. **Save.** Releasing the pointer submits the complete stroke as one action. The server validates it and processes edits in order for that room.
4. **Confirm.** The database accepts the write only if the previous revision matches. If another server saved first, CoDraw reloads the board and retries. Everyone receives the confirmed change, including the author.
5. **Recover.** A gap in revision numbers triggers a fresh snapshot. Clients also check the revision every 15 seconds and reload state on reconnect. An unfinished stroke can be lost during a disconnect.

**Storage trade-off.** Normal edits, undo, and redo send incremental changes over the network. The database still writes the complete board snapshot on every edit. This simplifies recovery, but writes get more expensive as a board grows. Each room allows up to 10,000 actions or 4 MiB of serialized history, whichever comes first, including redo. A stroke can contain up to 10,000 points and a text label up to 500 characters.

## Configuration

For custom settings, copy the example once if you do not already have a local configuration.

```bash
cp -n .env.example .env
```

Edit `.env` and restart the server. Keep credentials and local database files out of Git.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Network interface the server listens on |
| `PORT` | `3000` | HTTP and Socket.IO port |
| `SQLITE_FILE` | `data/codraw.sqlite` | Path to the local board database |
| `MONGODB_URI` | Unset | Select MongoDB in place of SQLite. Include the database name. |
| `REDIS_URL` | Unset | Enable cross-server events. Requires `MONGODB_URI`. |
| `BOARD_PASSWORD` | Unset | One shared password for all rooms |
| `JWT_SECRET` | Unset | Signing secret of at least 32 characters. Set together with `BOARD_PASSWORD`. |

### Password protection

By default, anyone who can access a room can edit or clear it. To require sign-in, set a shared `BOARD_PASSWORD` and generate a separate value for `JWT_SECRET` with `openssl rand -hex 32`.

After login, the tab holds an eight-hour token in memory. Refreshing requires signing in again. All signed-in users have the same permissions across rooms. The app has no individual accounts, room owners, or read-only roles.

### Deployment

- **One server.** Use a persistent disk for SQLite or configure MongoDB. Switching storage backends does not migrate existing boards.
- **Multiple servers.** Give every process the same MongoDB database, Redis connection, and sign-in settings. MongoDB stores the drawings. Redis forwards live events. Configure the load balancer for WebSockets and sticky sessions if polling is enabled.
- **Remote access.** Use HTTPS and configure access controls before sharing a public URL. Set `HOST=0.0.0.0` if your hosting platform requires it. Share the public hostname with collaborators.

## Testing

```bash
npm test
```

Five tests run locally. They cover room isolation and shared history, recovery after missed edits, SQLite persistence across restarts, invalid input, and password-protected connections.

The sixth test checks that two servers can exchange events through Redis and preserve concurrent edits in MongoDB. It is skipped unless **both** test URLs are supplied. With dedicated test services running, use the following command on macOS or Linux.

```bash
TEST_MONGODB_URI=mongodb://127.0.0.1:27017/codraw_test \
TEST_REDIS_URL=redis://127.0.0.1:6379 npm test
```

## Project structure

| Path | Responsibility |
| --- | --- |
| [public/index.html](public/index.html) · [public/style.css](public/style.css) | Canvas layout, drawing controls, and sign-in dialog |
| [public/script.js](public/script.js) | Pointer input, rendering, room synchronization, and export |
| [server/index.js](server/index.js) | Express app, Socket.IO events, edit queues, and Redis adapter |
| [server/store.js](server/store.js) | SQLite and MongoDB operations, revision checks, undo, and redo |
| [server/access.js](server/access.js) | Password checks, login throttling, and socket authentication |
| [server/validate.js](server/validate.js) | Room IDs, drawing payloads, and input limits |
| [test/board.test.js](test/board.test.js) | Integration tests |
| [.env.example](.env.example) | Optional local settings |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `.env not found. Continuing without it.` | Expected with the default local setup. Open the URL printed by the server. |
| `EADDRINUSE` | Stop the old process with **Ctrl+C**, or run `PORT=3001 npm start` on macOS or Linux. |
| `node:sqlite` is unavailable | Check `node -v`, switch to Node.js 24, and run `npm ci` again. |
| A collaborator sees a blank board | Compare the full room links, including `?room=`, and check that both browsers show **Live**. |
| A saved drawing is missing | Reopen the original room URL and confirm the server is using the same database and persistent disk. |

## Contributing

Fork the repository, create a branch, and run `npm test` before opening a pull request. For changes to collaboration, include steps to reproduce the behavior in two tabs. For visual changes, include a screenshot.

[Report an issue](https://github.com/krishnavermac/CoDraw/issues) · [View the repository](https://github.com/krishnavermac/CoDraw)

## Author

[Krishna Verma](https://github.com/krishnavermac) · B.Tech in Electronics and Communication Engineering, IIIT Allahabad
