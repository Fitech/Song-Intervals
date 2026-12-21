import express from 'express';
import cors from 'cors';
import fetch from 'node-fetch';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

dotenv.config({ path: path.join(process.cwd(), '..', '.env') });

const app = express();
const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '127.0.0.1';

// Spotify credentials - set these in .env file
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN?.replace(/\/+$/, '');
const REDIRECT_URI =
    process.env.SPOTIFY_REDIRECT_URI ||
    (PUBLIC_ORIGIN ? `${PUBLIC_ORIGIN}/auth/callback` : `http://127.0.0.1:${PORT}/auth/callback`);
const FRONTEND_URI = process.env.FRONTEND_URI || PUBLIC_ORIGIN || 'http://127.0.0.1:3005';
const PATTERNS_FILE = process.env.PATTERNS_FILE || path.resolve(process.cwd(), '..', 'data', 'patterns.json');

app.use(cors({ origin: FRONTEND_URI, credentials: true }));
app.use(express.json({ limit: '5mb' }));

app.get('/health', (_req, res) => {
    res.json({ ok: true });
});

// Optional local BLE bridge telemetry relay (used on Linux hosts like blackbox;
// stays inactive when no local bridge is running so browser Web Bluetooth works normally)
type BridgeSensorStatus = 'disconnected' | 'connecting' | 'connected';

interface BridgeTelemetry {
    lastUpdateAt: number;
    cadenceStatus: BridgeSensorStatus;
    speedStatus: BridgeSensorStatus;
    hrStatus: BridgeSensorStatus;
    cadenceDevice: string | null;
    speedDevice: string | null;
    hrDevice: string | null;
    rpm: number;
    speedMph: number;
    distanceMiles: number;
    hr: number;
}

const BRIDGE_STALE_MS = 12000;
let bridgeResetRequestedAt = 0;
let bridgeTelemetry: BridgeTelemetry = {
    lastUpdateAt: 0,
    cadenceStatus: 'disconnected',
    speedStatus: 'disconnected',
    hrStatus: 'disconnected',
    cadenceDevice: null,
    speedDevice: null,
    hrDevice: null,
    rpm: 0,
    speedMph: 0,
    distanceMiles: 0,
    hr: 0,
};

const sensorSseClients = new Set<express.Response>();

function getBridgeSnapshot() {
    const bridgeOnline =
        bridgeTelemetry.lastUpdateAt > 0 &&
        Date.now() - bridgeTelemetry.lastUpdateAt < BRIDGE_STALE_MS;
    if (!bridgeOnline) {
        return {
            bridgeOnline: false,
            cadenceStatus: 'disconnected' as BridgeSensorStatus,
            speedStatus: 'disconnected' as BridgeSensorStatus,
            hrStatus: 'disconnected' as BridgeSensorStatus,
            cadenceDevice: null,
            speedDevice: null,
            hrDevice: null,
            rpm: 0,
            speedMph: 0,
            distanceMiles: 0,
            hr: 0,
        };
    }
    return {
        bridgeOnline: true,
        ...bridgeTelemetry,
    };
}

function broadcastBridgeTelemetry() {
    if (sensorSseClients.size === 0) return;
    const payload = `data: ${JSON.stringify(getBridgeSnapshot())}\n\n`;
    for (const client of sensorSseClients) {
        try {
            client.write(payload);
        } catch {
            sensorSseClients.delete(client);
        }
    }
}

app.post('/api/sensors/bridge', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object') {
        return res.status(400).json({ error: 'invalid_sensor_payload' });
    }

    bridgeTelemetry = {
        lastUpdateAt: Date.now(),
        cadenceStatus: body.cadenceStatus || 'disconnected',
        speedStatus: body.speedStatus || 'disconnected',
        hrStatus: body.hrStatus || 'disconnected',
        cadenceDevice: body.cadenceDevice || null,
        speedDevice: body.speedDevice || null,
        hrDevice: body.hrDevice || null,
        rpm: Number(body.rpm) || 0,
        speedMph: Number(body.speedMph) || 0,
        distanceMiles: Number(body.distanceMiles) || 0,
        hr: Number(body.hr) || 0,
    };

    broadcastBridgeTelemetry();
    return res.json({ ok: true, resetRequestedAt: bridgeResetRequestedAt });
});

app.post('/api/sensors/bridge/reset', (_req, res) => {
    bridgeResetRequestedAt = Date.now();
    bridgeTelemetry = {
        ...bridgeTelemetry,
        cadenceStatus: 'disconnected',
        speedStatus: 'disconnected',
        hrStatus: 'disconnected',
        cadenceDevice: null,
        speedDevice: null,
        hrDevice: null,
        rpm: 0,
        speedMph: 0,
        distanceMiles: 0,
        hr: 0,
    };
    broadcastBridgeTelemetry();
    return res.json({ ok: true, resetRequestedAt: bridgeResetRequestedAt });
});

app.get('/api/sensors/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    sensorSseClients.add(res);
    res.write(`data: ${JSON.stringify(getBridgeSnapshot())}\n\n`);

    const keepAlive = setInterval(() => {
        try {
            res.write(': ping\n\n');
        } catch {
            clearInterval(keepAlive);
            sensorSseClients.delete(res);
        }
    }, 15000);

    req.on('close', () => {
        clearInterval(keepAlive);
        sensorSseClients.delete(res);
    });
});

// Server-side pattern library persistence
app.get('/api/patterns', (_req, res) => {
    try {
        if (!fs.existsSync(PATTERNS_FILE)) {
            return res.json({ library: null });
        }
        const raw = fs.readFileSync(PATTERNS_FILE, 'utf-8');
        const library = JSON.parse(raw);
        return res.json({ library });
    } catch (err) {
        console.error('Failed to read patterns file:', err);
        return res.status(500).json({ error: 'failed_to_read_patterns' });
    }
});

app.put('/api/patterns', (req, res) => {
    const library = req.body;
    if (!library || typeof library !== 'object' || !library.songs || typeof library.songs !== 'object') {
        return res.status(400).json({ error: 'invalid_pattern_library' });
    }

    try {
        const dir = path.dirname(PATTERNS_FILE);
        fs.mkdirSync(dir, { recursive: true });
        const tmpFile = `${PATTERNS_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(library, null, 2), 'utf-8');
        fs.renameSync(tmpFile, PATTERNS_FILE);
        return res.json({ ok: true, songCount: Object.keys(library.songs).length });
    } catch (err) {
        console.error('Failed to save patterns file:', err);
        return res.status(500).json({ error: 'failed_to_save_patterns' });
    }
});

// Generate random state for CSRF protection
function generateRandomString(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
}

// Step 1: Redirect to Spotify authorization
app.get('/auth/login', (req, res) => {
    const state = generateRandomString(16);
    const scopes = [
        'streaming',
        'user-read-email',
        'user-read-private',
        'user-read-playback-state',
        'user-modify-playback-state',
        'user-read-currently-playing',
        'playlist-read-private',
        'playlist-read-collaborative'
    ].join(' ');

    const params = new URLSearchParams({
        response_type: 'code',
        client_id: CLIENT_ID!,
        scope: scopes,
        redirect_uri: REDIRECT_URI,
        state: state
    });

    res.redirect(`https://accounts.spotify.com/authorize?${params.toString()}`);
});

// Step 2: Exchange authorization code for tokens
app.get('/auth/callback', async (req, res) => {
    const { code, error } = req.query;

    if (error) {
        return res.redirect(`${FRONTEND_URI}?error=${error}`);
    }

    try {
        const response = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Authorization': 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')
            },
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                code: code as string,
                redirect_uri: REDIRECT_URI
            })
        });

        const data = await response.json() as any;

        if (data.error) {
            return res.redirect(`${FRONTEND_URI}?error=${data.error}`);
        }

        // Redirect to frontend with tokens in URL params
        const params = new URLSearchParams({
            access_token: data.access_token,
            refresh_token: data.refresh_token,
            expires_in: data.expires_in.toString()
        });

        res.redirect(`${FRONTEND_URI}?${params.toString()}`);
    } catch (err) {
        console.error('Token exchange error:', err);
        res.redirect(`${FRONTEND_URI}?error=token_exchange_failed`);
    }
});

// Step 3: Refresh expired tokens
app.post('/auth/refresh', async (req, res) => {
    const { refresh_token } = req.body;

    if (!refresh_token) {
        return res.status(400).json({ error: 'Missing refresh_token' });
    }

    try {
        const response = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Authorization': 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')
            },
            body: new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: refresh_token
            })
        });

        const data = await response.json() as any;

        if (data.error) {
            return res.status(400).json({ error: data.error });
        }

        res.json({
            access_token: data.access_token,
            expires_in: data.expires_in
        });
    } catch (err) {
        console.error('Token refresh error:', err);
        res.status(500).json({ error: 'token_refresh_failed' });
    }
});

// Serve built frontend bundle in production when dist/ exists
const distDir = path.resolve(process.cwd(), '..', 'dist');
const indexHtml = path.join(distDir, 'index.html');
if (fs.existsSync(indexHtml)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
        res.sendFile(indexHtml);
    });
}

app.listen(PORT, HOST, () => {
    console.log(`Song-Intervals server running on http://${HOST}:${PORT}`);
    console.log(`Frontend URI: ${FRONTEND_URI}`);
    console.log(`Spotify Redirect URI: ${REDIRECT_URI}`);
});
