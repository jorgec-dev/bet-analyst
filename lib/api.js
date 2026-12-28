/*
 * football-data.org client. Keeps to the plan's request limit and is the only
 * code that uses the API key.
 */
const API = "https://api.football-data.org/v4";
const MINUTE = 60 * 1000;
const REFUSAL_TIME = 60 * MINUTE;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createClient({ apiKey = "", fetch = globalThis.fetch, perMinute = 10 }) {
  apiKey = apiKey.trim();
  const pending = new Map();  // path -> request under way
  const refusals = new Map(); // path -> { error, time }

  // Requests wait in line so the plan's limit per minute is never passed.
  // Urgent ones (a competition being opened) go before background history, which
  // also leaves a few requests a minute unused so that opening one never waits on it.
  const backgroundLimit = Math.max(1, perMinute - 2);
  const queue = [];
  let started = [];
  let blockedUntil = 0;
  let timer = null;
  function pump() {
    clearTimeout(timer);
    while (queue.length) {
      const now = Date.now();
      started = started.filter((time) => now - time < MINUTE);
      const urgent = queue.findIndex((job) => job.urgent);
      const limit = urgent >= 0 ? perMinute : backgroundLimit;
      const freeAt = started.length >= limit ? started[started.length - limit] + MINUTE : 0;
      const wait = Math.max(blockedUntil, freeAt) - now;
      if (wait > 0) {
        timer = setTimeout(pump, wait + 50);
        timer.unref();
        return;
      }
      const [job] = queue.splice(Math.max(urgent, 0), 1);
      started.push(now);
      request(job.apiPath).then(job.resolve, job.reject);
    }
  }
  const enqueue = (apiPath, urgent) =>
    new Promise((resolve, reject) => {
      queue.push({ apiPath, urgent, resolve, reject });
      pump();
    });

  async function request(apiPath) {
    if (!apiKey) throw new ApiError(503, "No API key yet. Copy .env.example to .env, paste your football-data.org key into it and restart the server.");
    if (!/^[\w-]+$/.test(apiKey)) throw new ApiError(503, "The API key in .env has unexpected characters. Paste it again and restart the server.");
    let response;
    try {
      response = await fetch(API + apiPath, {
        headers: { "X-Auth-Token": apiKey },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new ApiError(502, "Could not reach football-data.org. Check your internet connection.");
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body) return body;
    if (response.status === 429) {
      const seconds = Number(response.headers.get("X-RequestCounter-Reset")) || 60;
      blockedUntil = Date.now() + seconds * 1000;
      throw new ApiError(429, `football-data.org's request limit is reached. Try again in ${seconds} seconds.`);
    }
    if (response.status === 403) {
      throw new ApiError(403, "Your football-data.org plan does not include this data.");
    }
    if ([400, 401].includes(response.status)) {
      const reason = body?.message || body?.error || `status ${response.status}`;
      throw new ApiError(502, `football-data.org refused the request (${String(reason).replace(/\.$/, "")}). Check the key in .env.`);
    }
    throw new ApiError(502, `football-data.org had a problem (status ${response.status}). Try again later.`);
  }

  // Simultaneous calls for the same path share one request.
  return async function get(apiPath, urgent = false) {
    const refusal = refusals.get(apiPath);
    if (refusal && Date.now() - refusal.time < REFUSAL_TIME) throw refusal.error;
    if (pending.has(apiPath)) {
      const waiting = queue.find((job) => job.apiPath === apiPath);
      if (waiting && urgent) {
        waiting.urgent = true;
        pump();
      }
      return pending.get(apiPath);
    }
    const promise = enqueue(apiPath, urgent)
      .catch((error) => {
        // Asking again will not help, so do not spend requests on it.
        if (error.status === 403) refusals.set(apiPath, { error, time: Date.now() });
        throw error;
      })
      .finally(() => pending.delete(apiPath));
    pending.set(apiPath, promise);
    return promise;
  };
}

module.exports = { createClient, ApiError };
