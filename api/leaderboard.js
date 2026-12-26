// Vercel Node.js Function (Fluid Compute) — Live Leaderboard API
// Uses Upstash Redis REST API automatically when UPSTASH_REDIS_REST_URL & UPSTASH_REDIS_REST_TOKEN
// are configured on the project, and falls back seamlessly to warm-instance memory + seeded champions.

const SEED_ENTRIES = [
  { id: 'seed_1', name: 'Siddharth M', district: 'Alappuzha', character: 'captain', score: 38450, distance: 2640, coconuts: 612, ts: 1798180000000 },
  { id: 'seed_2', name: 'Anjali Nair', district: 'Kochi', character: 'dancer', score: 31200, distance: 2190, coconuts: 505, ts: 1798185000000 },
  { id: 'seed_3', name: 'Vishnu K', district: 'Thrissur', character: 'boy', score: 25840, distance: 1850, coconuts: 428, ts: 1798190000000 },
  { id: 'seed_4', name: 'Lakshmi R', district: 'Wayanad', character: 'girl', score: 20450, distance: 1560, coconuts: 342, ts: 1798195000000 },
  { id: 'seed_5', name: 'pranav_kv', district: 'Kozhikode', character: 'captain', score: 16900, distance: 1310, coconuts: 289, ts: 1798200000000 },
  { id: 'seed_6', name: 'Kavya Menon', district: 'Kottayam', character: 'girl', score: 14200, distance: 1120, coconuts: 244, ts: 1798205000000 },
  { id: 'seed_7', name: 'Rahul Dev', district: 'Thiruvananthapuram', character: 'boy', score: 11650, distance: 940, coconuts: 198, ts: 1798210000000 },
  { id: 'seed_8', name: 'Nandana S', district: 'Munnar', character: 'dancer', score: 9280, distance: 780, coconuts: 164, ts: 1798215000000 },
  { id: 'seed_9', name: 'Gokul Das', district: 'Kovalam', character: 'boy', score: 6840, distance: 590, coconuts: 118, ts: 1798220000000 },
  { id: 'seed_10', name: 'Fathima Z', district: 'Kozhikode', character: 'girl', score: 4520, distance: 420, coconuts: 82, ts: 1798225000000 },
  { id: 'seed_11', name: 'Kiran V', district: 'Alappuzha', character: 'boy', score: 2890, distance: 295, coconuts: 51, ts: 1798230000000 }
];

// Shared across concurrent & warm Fluid Compute invocations
const memoryBoard = new Map(SEED_ENTRIES.map((e) => [e.id, e]));

const REDIS_KEY = 'kerala_run:leaderboard:v1';

function sanitizeName(raw) {
  const cleaned = String(raw || '')
    .replace(/[^\p{L}\p{N}\s._-]/gu, '')
    .trim()
    .slice(0, 16);
  return cleaned.length >= 2 ? cleaned : 'Village Runner';
}

function sanitizeDistrict(raw) {
  const allowed = new Set([
    'Alappuzha', 'Kochi', 'Thrissur', 'Wayanad', 'Kozhikode',
    'Kottayam', 'Thiruvananthapuram', 'Munnar', 'Kovalam', 'Global'
  ]);
  const s = String(raw || '').trim();
  return allowed.has(s) ? s : 'Alappuzha';
}

function sanitizeCharacter(raw) {
  const allowed = new Set(['boy', 'girl', 'captain', 'dancer']);
  return allowed.has(raw) ? raw : 'boy';
}

async function readUpstashEntries() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  const res = await fetch(`${url.replace(/\/$/, '')}/hgetall/${encodeURIComponent(REDIS_KEY)}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) throw new Error(`Upstash read failed: ${res.status}`);
  const data = await res.json();
  const rawList = Array.isArray(data.result) ? data.result : [];
  const entries = [...SEED_ENTRIES];
  for (let i = 0; i < rawList.length; i += 2) {
    try {
      const parsed = JSON.parse(rawList[i + 1]);
      if (parsed && parsed.id) entries.push(parsed);
    } catch {}
  }
  return entries;
}

async function writeUpstashEntry(entry) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return false;

  const res = await fetch(`${url.replace(/\/$/, '')}/hset/${encodeURIComponent(REDIS_KEY)}/${encodeURIComponent(entry.id)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(JSON.stringify(entry))
  });
  if (!res.ok) throw new Error(`Upstash write failed: ${res.status}`);
  return true;
}

function rankAndTrim(entries, limit = 50) {
  const byId = new Map();
  for (const e of entries) {
    const prev = byId.get(e.id);
    if (!prev || e.score > prev.score) byId.set(e.id, e);
  }
  return [...byId.values()]
    .sort((a, b) => (b.score - a.score) || (b.distance - a.distance))
    .slice(0, limit);
}

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const scope = url.searchParams.get('scope') || 'all';
    const upstashEntries = await readUpstashEntries();
    const rawEntries = upstashEntries || [...memoryBoard.values()];

    let filtered = rawEntries;
    if (scope === 'daily') {
      const dayCutoff = Date.now() - 24 * 60 * 60 * 1000;
      const recent = rawEntries.filter((e) => e.id.startsWith('seed_') || e.ts >= dayCutoff);
      filtered = recent.length > 0 ? recent : rawEntries;
    }

    const entries = rankAndTrim(filtered, 50);
    return Response.json(
      {
        ok: true,
        storage: upstashEntries ? 'upstash' : 'fluid-live',
        entries
      },
      {
        headers: { 'Cache-Control': 'no-store, max-age=0' }
      }
    );
  } catch (err) {
    console.error('Leaderboard GET error:', err);
    return Response.json(
      { ok: true, storage: 'fallback', entries: rankAndTrim([...memoryBoard.values()], 50) },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const playerId = String(body.playerId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
    const score = Math.floor(Number(body.score) || 0);
    const distance = Math.floor(Number(body.distance) || 0);
    const coconuts = Math.floor(Number(body.coconuts) || 0);

    // Basic plausibility & anti-cheat bounds validation
    if (!playerId || score <= 0 || score > 2_500_000 || distance <= 0 || distance > 250_000 || coconuts < 0 || coconuts > 100_000) {
      return Response.json({ ok: false, error: 'Invalid score submission' }, { status: 400 });
    }
    if (score > distance * 120 + coconuts * 80 + 5000) {
      return Response.json({ ok: false, error: 'Score exceeds plausible ratio' }, { status: 400 });
    }

    const entry = {
      id: `p_${playerId}`,
      name: sanitizeName(body.name),
      district: sanitizeDistrict(body.district),
      character: sanitizeCharacter(body.character),
      score,
      distance,
      coconuts,
      ts: Date.now()
    };

    const existing = memoryBoard.get(entry.id);
    if (!existing || entry.score >= existing.score) {
      memoryBoard.set(entry.id, entry);
      if (memoryBoard.size > 300) {
        const top = rankAndTrim([...memoryBoard.values()], 150);
        memoryBoard.clear();
        for (const item of top) memoryBoard.set(item.id, item);
      }
    }

    let persistedUpstash = false;
    try {
      const currentUpstash = await readUpstashEntries();
      if (currentUpstash) {
        const prev = currentUpstash.find((x) => x.id === entry.id);
        if (!prev || entry.score >= prev.score) {
          persistedUpstash = await writeUpstashEntry(entry);
        } else {
          persistedUpstash = true;
        }
      }
    } catch (storageErr) {
      console.error('Leaderboard Upstash sync warning:', storageErr);
    }

    const all = persistedUpstash ? (await readUpstashEntries()) : [...memoryBoard.values()];
    const entries = rankAndTrim(all || [...memoryBoard.values()], 50);

    return Response.json(
      {
        ok: true,
        storage: persistedUpstash ? 'upstash' : 'fluid-live',
        entries
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    console.error('Leaderboard POST error:', err);
    return Response.json({ ok: false, error: 'Failed to record score' }, { status: 500 });
  }
}
