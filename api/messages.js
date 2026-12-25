'use strict';

const crypto = require('crypto');

const MESSAGES_KEY = 'christmas:messages';
const NEXT_ID_KEY = 'christmas:next_id';
const MAX_BODY_BYTES = 10000;
const MAX_LIST = 300;
const RATE_LIMIT_MAX = 3;
const RATE_LIMIT_WINDOW_SEC = 60;

function getRedisConfig() {
  const candidates = [
    ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
    ['KV_REST_API_URL', 'KV_REST_API_TOKEN'],
  ];
  for (const [urlKey, tokenKey] of candidates) {
    if (process.env[urlKey] && process.env[tokenKey]) {
      return {
        url: process.env[urlKey].replace(/\/+$/, ''),
        token: process.env[tokenKey],
      };
    }
  }
  // Support custom Vercel Storage prefixes such as <PREFIX>_REST_API_URL / <PREFIX>_REDIS_REST_URL
  for (const [key, value] of Object.entries(process.env)) {
    if (!value) continue;
    const match = key.match(/^(.+_(?:REST_API|REDIS_REST))_URL$/);
    if (match) {
      const token = process.env[`${match[1]}_TOKEN`];
      if (token) {
        return { url: value.replace(/\/+$/, ''), token };
      }
    }
  }
  return null;
}

async function redisCommand(cfg, command) {
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) {
    throw new Error(`Redis HTTP ${res.status}`);
  }
  const data = await res.json();
  if (data && data.error) {
    throw new Error(data.error);
  }
  return data.result;
}

function setHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      const size = Buffer.byteLength(JSON.stringify(req.body), 'utf8');
      if (size > MAX_BODY_BYTES) return { error: 413 };
      return { data: req.body };
    }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return { error: 413 };
    try {
      return { data: JSON.parse(raw) };
    } catch {
      return { error: 400 };
    }
  }

  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        resolve({ error: 413 });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve({ data: JSON.parse(raw) });
      } catch {
        resolve({ error: 400 });
      }
    });
    req.on('error', () => {
      if (!aborted) resolve({ error: 400 });
    });
  });
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

module.exports = async function handler(req, res) {
  setHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const cfg = getRedisConfig();
  if (!cfg) {
    return sendJson(res, 503, { error: 'Storage unavailable' });
  }

  try {
    if (req.method === 'GET') {
      const rawItems = await redisCommand(cfg, ['LRANGE', MESSAGES_KEY, '0', String(MAX_LIST - 1)]);
      const items = [];
      if (Array.isArray(rawItems)) {
        for (const item of rawItems) {
          try {
            const parsed = typeof item === 'string' ? JSON.parse(item) : item;
            if (parsed && typeof parsed.message === 'string') {
              items.push({
                id: parsed.id,
                name: parsed.name || 'Anonymous',
                message: parsed.message,
                created_at: parsed.created_at,
              });
            }
          } catch {
            // Skip malformed entry
          }
        }
      }
      return sendJson(res, 200, items);
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.toLowerCase().startsWith('application/json')) {
      return sendJson(res, 415, { error: 'JSON required' });
    }

    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > MAX_BODY_BYTES) {
      return sendJson(res, 413, { error: 'Too large' });
    }

    const parsed = await readJsonBody(req);
    if (parsed.error === 413) return sendJson(res, 413, { error: 'Too large' });
    if (parsed.error || !parsed.data || typeof parsed.data !== 'object') {
      return sendJson(res, 400, { error: 'Invalid input' });
    }

    const { name: rawName, message: rawMessage } = parsed.data;
    if (typeof rawMessage !== 'string' || (rawName !== undefined && typeof rawName !== 'string')) {
      return sendJson(res, 400, { error: 'Invalid input' });
    }

    const name = (rawName || '').trim() || 'Anonymous';
    const message = rawMessage.trim();
    const nameLen = [...name].length;
    const messageLen = [...message].length;
    if (!messageLen || messageLen > 500 || nameLen > 40) {
      return sendJson(res, 400, { error: 'Invalid length' });
    }

    const ipHash = crypto
      .createHash('sha256')
      .update(`${cfg.token}:${getClientIp(req)}`)
      .digest('hex')
      .slice(0, 24);
    const rlKey = `christmas:rl:${ipHash}`;
    const count = Number(await redisCommand(cfg, ['INCR', rlKey]));
    if (count === 1) {
      await redisCommand(cfg, ['EXPIRE', rlKey, String(RATE_LIMIT_WINDOW_SEC)]);
    } else if (count > RATE_LIMIT_MAX) {
      const ttl = Number(await redisCommand(cfg, ['TTL', rlKey]));
      if (ttl < 0) {
        await redisCommand(cfg, ['EXPIRE', rlKey, String(RATE_LIMIT_WINDOW_SEC)]);
      }
      return sendJson(res, 429, { error: 'Rate limit' });
    }

    const id = Number(await redisCommand(cfg, ['INCR', NEXT_ID_KEY]));
    const record = {
      id,
      name,
      message,
      created_at: new Date().toISOString(),
    };

    await redisCommand(cfg, ['LPUSH', MESSAGES_KEY, JSON.stringify(record)]);

    return sendJson(res, 201, record);
  } catch (err) {
    console.error('messages api error:', err);
    return sendJson(res, 503, { error: 'Storage unavailable' });
  }
};
