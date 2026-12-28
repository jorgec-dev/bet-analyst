/*
 * Team and league icons. Each one is downloaded from football-data.org the first
 * time it is needed, then kept in data/crests/ as <team id>.png or <league code>.png.
 * No API key is involved.
 */
const fs = require("node:fs/promises");
const path = require("node:path");

const SOURCE = "https://crests.football-data.org";
const HOUR = 60 * 60 * 1000;
const RENEW_AFTER = 300 * 24 * HOUR; // about once a season, in case a club changes its badge
const RETRY_AFTER = HOUR;            // wait after a failed download
const MAX_SIZE = 1024 * 1024;
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// League code -> name of its icon at football-data.org. PD.png and SA.png also
// exist there, but show logos those leagues no longer use.
const LEAGUE_ICONS = { PPL: "PPL", PD: "laliga", PL: "PL", SA: "c111", CL: "CL", EL: "EL" };

// isKnown says whether a team id is in the database. Only those teams and the
// leagues above are ever downloaded. An id below is a team id or a league code.
function createCrests({ folder, isKnown, fetch = globalThis.fetch, now = Date.now }) {
  const pending = new Map(); // id -> download under way
  const failed = new Map();  // id -> time of the last failure

  async function download(id, file) {
    const response = await fetch(`${SOURCE}/${LEAGUE_ICONS[id] ?? id}.png`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const image = Buffer.from(await response.arrayBuffer());
    if (image.length > MAX_SIZE || !image.subarray(0, 8).equals(PNG_START)) throw new Error("did not send a PNG image");
    // Written under another name first, so a half-saved icon is never shown.
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(`${file}.part`, image);
    await fs.rename(`${file}.part`, file);
    return image;
  }

  function downloadOnce(id, file) {
    if (now() - (failed.get(id) ?? -Infinity) < RETRY_AFTER) return Promise.resolve(null);
    if (!pending.has(id)) {
      pending.set(id, download(id, file)
        .catch((error) => {
          failed.set(id, now());
          console.warn(`Icon of ${LEAGUE_ICONS[id] ? "league" : "team"} ${id}: ${error.message}`);
          return null;
        })
        .finally(() => pending.delete(id)));
    }
    return pending.get(id);
  }

  // Resolves to the image, or null when there is none.
  return async function getCrest(id) {
    if (!LEAGUE_ICONS[id] && !isKnown(id)) return null;
    const file = path.join(folder, `${id}.png`);
    try {
      const [image, { mtimeMs }] = await Promise.all([fs.readFile(file), fs.stat(file)]);
      if (now() - mtimeMs > RENEW_AFTER) downloadOnce(id, file); // the old one is used meanwhile
      return image;
    } catch {
      return downloadOnce(id, file);
    }
  };
}

module.exports = { createCrests };
